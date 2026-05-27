import { useState, useCallback, useEffect, useRef } from "react";
import {
  Button,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  List,
  PlayCircle,
  Star,
  Trash2,
  X,
} from "../components/ui";
import { DB } from "../lib/db";
import { QuestionComments } from "../components/QuestionComments";
import { streamAiExplanation } from "../lib/aiExplanation";
import {
  trackProgressUpsert,
  trackProgressDeletes,
  flushProgressBeforeLeave,
  flushProgressNow,
} from "../lib/progressSync";
import {
  flushLibraryNow,
  getLocalLibraryItem,
  queueLibraryQuizStateMerge,
  queueLibrarySummaryRefresh,
} from "../lib/librarySync";
import { MarkdownText } from "../components/MarkdownText";
import { InlineMarkdownEditor } from "../components/InlineMarkdownEditor";
import { getCurrentUser, isRootUser } from "../lib/pb";
import { queueRootQuestionEdit } from "../lib/rootEditQueue";

const extractAnswerKeys = (value) => {
  if (Array.isArray(value)) {
    return [...new Set(value.flatMap((item) => extractAnswerKeys(item)))].sort();
  }

  if (value === null || value === undefined) return [];

  const raw = String(value).trim().toUpperCase();
  if (!raw) return [];

  if (/^[A-Z]+$/.test(raw)) {
    return [...new Set(raw.split(""))].sort();
  }

  const matches = raw.match(/[A-Z]/g) || [];
  return [...new Set(matches)].sort();
};

const serializeAnswerKeys = (keys = []) => [...new Set(keys)].sort().join(",");
const AI_EXPLANATION_CACHE_VERSION = "v3-essay-direct";

const isEssayQuestion = (question) =>
  question?.isEssay === true || question?.type === "essay";

const isMultipleQuestion = (question) => {
  if (!question) return false;
  if (isEssayQuestion(question)) return false;
  if (question.is_Multiple) return true;
  return extractAnswerKeys(question.answer).length >= 2;
};

const evaluateSelection = (selectedValue, question) => {
  if (isEssayQuestion(question)) {
    return {
      selectedKeys: [],
      answerKeys: [],
      missingKeys: [],
      wrongKeys: [],
      isCorrect: false,
      isPartial: false,
    };
  }

  const selectedKeys = extractAnswerKeys(selectedValue);
  const answerKeys = extractAnswerKeys(question?.answer);
  const selectedSet = new Set(selectedKeys);
  const answerSet = new Set(answerKeys);

  const missingKeys = answerKeys.filter((key) => !selectedSet.has(key));
  const wrongKeys = selectedKeys.filter((key) => !answerSet.has(key));
  const isCorrect =
    answerKeys.length > 0 && missingKeys.length === 0 && wrongKeys.length === 0;
  const isPartial =
    !isCorrect && selectedKeys.length > 0 && missingKeys.length > 0 && wrongKeys.length === 0;

  return {
    selectedKeys,
    answerKeys,
    missingKeys,
    wrongKeys,
    isCorrect,
    isPartial,
  };
};

const getRecordStatus = (question, record) => {
  if (isEssayQuestion(question)) return "essay";
  if (!isAnsweredRecord(record)) return "unanswered";
  if (record.isCorrect) return "correct";

  const isMulti = isMultipleQuestion(question);
  if (record.isPartial || (isMulti && evaluateSelection(record.selected, question).isPartial)) {
    return "partial";
  }

  return "wrong";
};

const isAnsweredRecord = (record) => {
  if (!record) return false;
  return (
    String(record.selected || "").trim().length > 0 ||
    !!record.isCorrect ||
    !!record.isPartial
  );
};

const showToast = (text) => {
  const toast = document.createElement("div");
  toast.innerText = text;
  toast.style.cssText =
    "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);background:rgba(0,0,0,0.82);color:#fff;padding:10px 20px;border-radius:8px;z-index:9999;";
  document.body.appendChild(toast);
  setTimeout(() => {
    if (toast.parentNode) document.body.removeChild(toast);
  }, 1500);
};

const fallbackCopyText = (text) => {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "0";
  textarea.style.left = "0";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);

  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }

  document.body.removeChild(textarea);
  return ok;
};

const copyTextRobust = async (text) => {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy copy path
    }
  }

  return fallbackCopyText(text);
};

const stripHtmlToText = (html = "") =>
  String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

const hasOfficialExplanation = (question) => {
  const raw = stripHtmlToText(question?.explanation || "");
  if (!raw) return false;
  return !["暂无解析", "无解析", "暂无", "略", "暂无参考解析"].includes(raw);
};

const getChapterTitleById = (subject, chapterId) => {
  const chapters = Array.isArray(subject?.chapters) ? subject.chapters : [];
  return chapters.find((item) => item?.id === chapterId)?.title || "";
};

const normalizeDisplayText = (value = "") => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => normalizeDisplayText(item))
      .filter(Boolean)
      .join("\n");
  }
  return String(value).trim();
};


const sanitizeReasoningForDisplay = (value = "") => {
  let text = String(value || "");
  if (!text.trim()) return "";

  text = text.replace(/```json/gi, "").replace(/```/g, "");
  text = text.replace(/\r/g, "");
  text = text.replace(/\u00A0/g, " ");

  const blockReplacements = [
    [/首先\s*summary\s*[:：]/gi, "\n总体结论："],
    [/\bsummary\b\s*[:：]/gi, "\n总体结论："],
    [/然后\s*reference_answer_check(?:里)?\s*[:：，]?/gi, "\n参考答案校验："],
    [/reference_answer_check里，/gi, "\n参考答案校验："],
    [/\breference_answer_check\b\s*[:：]/gi, "\n参考答案校验："],
    [/然后\s*选项部分逐个来\s*[:：]/gi, "\n选项分析：\n"],
    [/然后\s*options(?:数组)?\s*[:：]/gi, "\n选项分析：\n"],
    [/\boptions(?:数组)?\b\s*[:：]/gi, "\n选项分析：\n"],
    [/is_reference_answer_correct\s*(?:是|[:：])\s*true/gi, "参考答案基本可信"],
    [/is_reference_answer_correct\s*(?:是|[:：])\s*false/gi, "参考答案可能有误"],
    [/correct_answer\s*(?:是|[:：])\s*"?([A-Z]+)"?/gi, "AI判断答案：$1"],
    [/AI判断答案\s*[:：]\s*"?([A-Z]+)"?/gi, "AI判断答案：$1"],
    [/reason\s*(?:是|[:：])/gi, "说明："],
    [/说明：\s*参考答案符合/gi, "说明：参考答案符合"],
  ];

  blockReplacements.forEach(([pattern, replacement]) => {
    text = text.replace(pattern, replacement);
  });

  text = text.replace(
    /第[一二三四五六七八九十]+个key\s*[:：]\s*([A-Z])\s*[,，；;]?\s*judgement\s*[:：]\s*(正确|错误|存疑)\s*[,，；;]?\s*reason\s*[:：]\s*/gi,
    "\n$1. $2\n"
  );
  text = text.replace(
    /(?:第[一二三四五六七八九十]+个)?key\s*[:：]\s*([A-Z])\s*[,，；;]?\s*judgement\s*[:：]\s*(正确|错误|存疑)\s*[,，；;]?\s*reason\s*[:：]\s*/gi,
    "\n$1. $2\n"
  );
  text = text.replace(
    /([A-Z])选项[^:：\n]{0,20}[:：]\s*(正确|错误|存疑)\s*[，,；;]?\s*/g,
    "\n$1. $2\n"
  );
  text = text.replace(
    /([A-Z])\.\s*(正确|错误|存疑)\s*/g,
    "\n$1. $2\n"
  );
  text = text.replace(
    /第[一二三四五六七八九十]+个选项\s*[:：]\s*([A-Z])\s*[,，；;]?\s*判断\s*[:：]\s*(正确|错误|存疑)\s*[,，；;]?\s*说明\s*[:：]\s*/g,
    "\n$1. $2\n"
  );

  const inlineCleanupPatterns = [
    /用户现在需要处理这道[^。！？]*[。！？]?/g,
    /然后把这些整理成符合要求的JSON就行[^。！？]*[。！？]?/g,
    /然后把这些整成合法的JSON[^。！？]*[。！？]?/g,
    /现在组织语言[^。！？]*[。！？]?/g,
    /等下，再核对一下[^。！？]*[。！？]?/g,
    /对的，那各个选项的判断都没问题[。！？]?/g,
    /现在写出来[:：]?/g,
    /不对，只要是正常的JSON格式就行[。！？]?/g,
    /现在输出[。！？]?/g,
    /注意格式对[^。！？]*[。！？]?/g,
    /注意转义引号啥的[。！？]?/g,
    /对，这样就对了[。！？]?/g,
  ];

  inlineCleanupPatterns.forEach((pattern) => {
    text = text.replace(pattern, " ");
  });

  const simpleReplacements = [
    [/\bjudgement\b/gi, "判断"],
    [/\bkey\b/gi, "选项"],
    [/\btrue\b/gi, "是"],
    [/\bfalse\b/gi, "否"],
  ];

  simpleReplacements.forEach(([pattern, replacement]) => {
    text = text.replace(pattern, replacement);
  });

  const polishedMarkers = [
    /\n本题正确答案为/g,
    /\n本题答案为/g,
  ];
  let polishedCutIndex = -1;
  polishedMarkers.forEach((pattern) => {
    let match;
    while ((match = pattern.exec(text))) {
      polishedCutIndex = Math.max(polishedCutIndex, match.index + 1);
    }
  });
  if (polishedCutIndex > 0 && text.length - polishedCutIndex > 80) {
    text = text.slice(polishedCutIndex);
  }

  text = text
    .replace(/[{}[\]"]+/g, "")
    .replace(/\s*[,，；;]\s*(?=\n|$)/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^\s+|\s+$/g, "");

  const rawLines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^(首先|然后|现在|对的|对，这样)/.test(line));

  const lines = [];
  for (const line of rawLines) {
    if (!lines.length || lines[lines.length - 1] !== line) {
      lines.push(line);
    }
  }

  const merged = [];
  for (const line of lines) {
    const prev = merged[merged.length - 1] || "";
    if (
      prev &&
      !/[：:。！？]$/.test(prev) &&
      !/^(总体结论|参考答案校验|参考答案基本可信|参考答案可能有误|AI判断答案|说明|选项分析|[A-Z]\. )/.test(line)
    ) {
      merged[merged.length - 1] = `${prev} ${line}`;
    } else {
      merged.push(line);
    }
  }

  return merged.join("\n");
};

const createEmptyAiState = () => ({
  status: "idle",
  error: "",
  explanation: null,
  reasoning: "",
  rawAnswer: "",
  liveExpanded: true,
});

const getAiStateForRender = (state) => state || createEmptyAiState();


export const QuizView = ({ params, onBack }) => {
  const [questions, setQuestions] = useState([]);
  const [copyWithAnswer, setCopyWithAnswer] = useState(
    () => localStorage.getItem("pref_copy_answer") === "true"
  );
  const [loading, setLoading] = useState(true);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState({});
  const [draftSelections, setDraftSelections] = useState({});
  const [essayAnswerVisible, setEssayAnswerVisible] = useState({});
  const [aiStates, setAiStates] = useState({});
  const [showDirectory, setShowDirectory] = useState(false);
  const [isAutoNavigating, setIsAutoNavigating] = useState(false);
  const [rootEditorQuestionId, setRootEditorQuestionId] = useState("");
  const [rootQuestionText, setRootQuestionText] = useState("");
  const [rootAnswerText, setRootAnswerText] = useState("");
  const [autoNext, setAutoNext] = useState(() => {
    const saved = localStorage.getItem("pref_auto_next");
    return saved === null ? true : saved === "true";
  });
  const [kbFocusKey, setKbFocusKey] = useState(null);
  const activeFilter = params.config?.filter || "all";
  const normalizedFilter = activeFilter === "todo" ? "memorize" : activeFilter;
  const isMemorizeMode = normalizedFilter === "memorize";
  const lastQKey = `last_qid_${params.cid}_${normalizedFilter}`;
  const modeTextMap = {
    memorize: "当前为背题模式（不记录作答，直接显示答案）",
    error: "当前为错题模式",
    star: "当前为收藏题模式",
  };

  const touchStartRef = useRef({ x: 0, y: 0 });
  const touchEndRef = useRef({ x: 0, y: 0 });
  const aiControllersRef = useRef(new Map());
  const currentQuestionIdRef = useRef(null);
  const keyboardStateRef = useRef({});
  const rootUser = isRootUser(getCurrentUser());

  const updateAiState = (questionId, updater) => {
    if (!questionId) return;
    setAiStates((prev) => {
      const current = getAiStateForRender(prev[questionId]);
      const nextState =
        typeof updater === "function" ? updater(current) : { ...current, ...updater };
      return {
        ...prev,
        [questionId]: nextState,
      };
    });
  };

  const queueCurrentQuizState = useCallback((questionId) => {
    const subscribeId = params?.subject?.subscribeId;
    if (!subscribeId || !params?.cid) return;

    void queueLibraryQuizStateMerge(subscribeId, {
      lastChapterId: params.cid,
      lastFilter: normalizedFilter,
      shuffleQ: !!params?.config?.shuffleQ,
      shuffleO: !!params?.config?.shuffleO,
      filterConfigs: params?.config?.filterConfigs || {
        [normalizedFilter]: {
          startMode: params?.config?.startMode || "resume",
          includeChoice: params?.config?.includeChoice !== false,
          includeEssay: params?.config?.includeEssay !== false,
        },
      },
      positions: questionId
        ? {
            [params.cid]: {
              [normalizedFilter]: questionId,
            },
          }
        : {},
    }).catch(() => false);
  }, [normalizedFilter, params]);

  const queueCurrentSummary = useCallback(() => {
    const subscribeId = params?.subject?.subscribeId;
    if (!subscribeId) return;
    void queueLibrarySummaryRefresh(subscribeId).catch(() => false);
  }, [params?.subject?.subscribeId]);

  const handleBack = async () => {
    setShowDirectory(false);

    try {
      persistCurrentRootEdit();

      await flushProgressBeforeLeave();
      await flushLibraryNow({
        timeoutMs: 2500,
        includePull: false,
        reason: "quiz-leave",
      }).catch(() => false);
    } finally {
      onBack?.();
    }
  };

  const handleTouchStart = (e) => {
    if (showDirectory || isAutoNavigating) return;
    const touch = e.touches?.[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    touchEndRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchMove = (e) => {
    if (showDirectory || isAutoNavigating) return;
    const touch = e.touches?.[0];
    if (!touch) return;
    touchEndRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = () => {
    if (showDirectory || isAutoNavigating) return;

    const deltaX = touchEndRef.current.x - touchStartRef.current.x;
    const deltaY = touchEndRef.current.y - touchStartRef.current.y;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    if (absX < 60) return;
    if (absY > 80) return;
    if (absX <= absY) return;

    if (deltaX < 0) {
      goNext();
    } else {
      goPrev();
    }
  };

  useEffect(() => {
    localStorage.setItem("pref_copy_answer", copyWithAnswer);
  }, [copyWithAnswer]);

  useEffect(() => {
    localStorage.setItem("pref_auto_next", autoNext);
  }, [autoNext]);

  useEffect(() => {
    if (questions[currentIndex] && params.cid) {
      localStorage.setItem(lastQKey, questions[currentIndex].id);
      queueCurrentQuizState(questions[currentIndex].id);
    }
  }, [currentIndex, questions, params.cid, lastQKey, queueCurrentQuizState]);

  useEffect(() => {
    currentQuestionIdRef.current = questions[currentIndex]?.id || null;
  }, [questions, currentIndex]);


  useEffect(() => {
    setKbFocusKey(null);
  }, [currentIndex, showDirectory]);

  useEffect(() => {
    const controllers = aiControllersRef.current;
    return () => {
      controllers.forEach((controller) => controller.abort());
      controllers.clear();
    };
  }, []);

  useEffect(() => {
    const handleHistoryBackSync = () => {
      void flushProgressNow({
        timeoutMs: 2000,
        keepalive: true,
        includePull: false,
        reason: "history-pop",
      }).catch(() => false);

      void flushLibraryNow({
        timeoutMs: 2000,
        keepalive: true,
        includePull: false,
        reason: "history-pop-library",
      }).catch(() => false);
    };

    window.addEventListener("popstate", handleHistoryBackSync);
    return () => window.removeEventListener("popstate", handleHistoryBackSync);
  }, []);

  useEffect(() => {
    if (!params.cid) return;
    const cfg = params.config || {
      filter: "all",
      startMode: "resume",
      shuffleQ: false,
      shuffleO: false,
      includeChoice: true,
      includeEssay: true,
    };
    setLoading(true);
    setDraftSelections({});
    setKbFocusKey(null);

    DB.getQuestions(params.cid).then(async (allList) => {
      const allIds = allList.map((q) => q.id);
      const savedRecords = await DB.getRecords(allIds);
      const libraryItem = await getLocalLibraryItem(params?.subject?.subscribeId);
      const remoteQuizState = libraryItem?.quizState || {};
      setAnswers(savedRecords);

      let finalQuestions = [...allList];

      const includeChoice = cfg.includeChoice !== false || cfg.includeEssay === false;
      const includeEssay = cfg.includeEssay !== false;
      finalQuestions = finalQuestions.filter((q) => {
        const isEssay = isEssayQuestion(q);
        return isEssay ? includeEssay : includeChoice;
      });

      if (cfg.filter === "todo") {
        finalQuestions = finalQuestions.filter((q) => !isAnsweredRecord(savedRecords[q.id]));
      } else if (cfg.filter === "error") {
        finalQuestions = finalQuestions.filter(
          (q) => isAnsweredRecord(savedRecords[q.id]) && !savedRecords[q.id].isCorrect
        );
      } else if (cfg.filter === "star") {
        finalQuestions = finalQuestions.filter((q) => savedRecords[q.id] && savedRecords[q.id].starred);
      }

      if (cfg.shuffleQ) {
        for (let i = finalQuestions.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [finalQuestions[i], finalQuestions[j]] = [finalQuestions[j], finalQuestions[i]];
        }
      }

      if (cfg.shuffleO) {
        finalQuestions = finalQuestions.map((q) => {
          const entries = Object.entries(q.options || {});
          for (let i = entries.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [entries[i], entries[j]] = [entries[j], entries[i]];
          }
          return {
            ...q,
            options: Object.fromEntries(entries),
          };
        });
      }

      if (finalQuestions.length === 0) {
        setQuestions([]);
        setCurrentIndex(0);
        setLoading(false);
        return;
      }

      setQuestions(finalQuestions);

      let targetIndex = 0;
      if (cfg.startMode === "resume") {
        const localLastQId = localStorage.getItem(lastQKey);
        const remoteLastQId = remoteQuizState?.positions?.[params.cid]?.[normalizedFilter] || "";
        const lastQId = localLastQId || remoteLastQId;
        if (lastQId) {
          const idx = finalQuestions.findIndex((q) => q.id === lastQId);
          if (idx !== -1) targetIndex = idx;
        }
      } else if (cfg.startMode === "todo_first") {
        const idx = finalQuestions.findIndex((q) => !isAnsweredRecord(savedRecords[q.id]));
        if (idx !== -1) targetIndex = idx;
      }

      setCurrentIndex(targetIndex);
      setLoading(false);
    });
  }, [
    params.cid,
    params.config,
    lastQKey,
    normalizedFilter,
    params?.subject?.subscribeId,
  ]);

  const currentQuestion = questions[currentIndex];
  const currentRecord = answers[currentQuestion?.id];
  const currentStarred = !!currentRecord?.starred;
  const currentDraftKeys = extractAnswerKeys(draftSelections[currentQuestion?.id]);
  const currentIsEssay = isEssayQuestion(currentQuestion);
  const currentIsMultiple = isMultipleQuestion(currentQuestion);
  const currentEval = evaluateSelection(currentRecord?.selected, currentQuestion);
  const currentStatus = getRecordStatus(currentQuestion, currentRecord);
  const hasAnswered = !!currentRecord;
  const showAnswer = currentIsEssay || hasAnswered || isMemorizeMode;
  const currentEssayAnswer = currentIsEssay ? normalizeDisplayText(currentQuestion?.answer) : "";
  const hasImportedEssayAnswer = currentEssayAnswer.length > 0;
  const isImportedEssayAnswerVisible =
    hasImportedEssayAnswer && (rootUser || isMemorizeMode || !!essayAnswerVisible[currentQuestion?.id]);
  const hasBuiltInExplanation = hasOfficialExplanation(currentQuestion);
  const currentChapterTitle = getChapterTitleById(params?.subject, params?.cid);
  const currentAiState = getAiStateForRender(
    currentQuestion?.id ? aiStates[currentQuestion.id] : null
  );
  const currentAiLoading =
    currentAiState.status === "loading" || currentAiState.status === "streaming";
  const currentAiExplanation = currentAiState.explanation;
  const currentAiReasoningDisplay = sanitizeReasoningForDisplay(currentAiState.reasoning);
  const currentAiError = currentAiState.error;
  const rootEditorActive = rootUser && currentIsEssay && !!currentQuestion;
  const rootEditDirty =
    rootEditorActive &&
    rootEditorQuestionId === currentQuestion?.id &&
    (rootQuestionText !== String(currentQuestion?.text || "") ||
      rootAnswerText !== currentEssayAnswer);

  useEffect(() => {
    if (!currentQuestion?.id || !currentIsEssay || hasImportedEssayAnswer) return;
    if (isAnsweredRecord(currentRecord)) return;

    const record = {
      id: currentQuestion.id,
      selected: "",
      isCorrect: true,
      isPartial: false,
      starred: !!currentRecord?.starred,
      timestamp: Date.now(),
    };

    setAnswers((prev) => {
      if (isAnsweredRecord(prev[currentQuestion.id])) return prev;
      return { ...prev, [currentQuestion.id]: record };
    });

    void DB.saveRecord(record);
    void trackProgressUpsert(record);
    if (params?.subject?.subscribeId) {
      void queueLibrarySummaryRefresh(params.subject.subscribeId).catch(() => false);
    }
  }, [
    currentQuestion?.id,
    currentIsEssay,
    hasImportedEssayAnswer,
    currentRecord,
    params?.subject?.subscribeId,
  ]);

  useEffect(() => {
    if (!rootEditorActive || !currentQuestion?.id) return;

    setRootEditorQuestionId(currentQuestion.id);
    setRootQuestionText(String(currentQuestion.text || ""));
    setRootAnswerText(currentEssayAnswer);
  }, [rootEditorActive, currentQuestion?.id, currentQuestion?.text, currentEssayAnswer]);

  const applyRootQuestionDraft = ({ text = rootQuestionText, answer = rootAnswerText } = {}) => {
    if (!rootEditorActive || !currentQuestion?.id) return false;

    const nextQuestion = {
      ...currentQuestion,
      text: String(text || ""),
      answer: String(answer || ""),
    };

    setRootEditorQuestionId(currentQuestion.id);
    setRootQuestionText(nextQuestion.text);
    setRootAnswerText(nextQuestion.answer);
    setQuestions((prev) =>
      prev.map((item) => (item.id === currentQuestion.id ? nextQuestion : item))
    );
    queueRootQuestionEdit(params?.subject, currentQuestion, nextQuestion);

    void DB.updateQuestion(nextQuestion)
      .catch((e) => alert(e?.message || "本地保存失败"));

    return true;
  };

  const persistCurrentRootEdit = () => {
    if (!rootEditorActive || !currentQuestion?.id) return false;
    if (!rootEditDirty) return true;
    return applyRootQuestionDraft();
  };

  const saveAnswerRecord = (selectedKeys) => {
    if (!currentQuestion) return;
    if (currentIsEssay) return;

    const evaluation = evaluateSelection(selectedKeys, currentQuestion);
    const record = {
      id: currentQuestion.id,
      selected: serializeAnswerKeys(selectedKeys),
      isCorrect: evaluation.isCorrect,
      isPartial: evaluation.isPartial,
      starred: !!currentRecord?.starred,
      timestamp: Date.now(),
    };

    setAnswers((prev) => ({ ...prev, [currentQuestion.id]: record }));
    setDraftSelections((prev) => {
      const next = { ...prev };
      delete next[currentQuestion.id];
      return next;
    });

    void DB.saveRecord(record);
    void trackProgressUpsert(record);
    queueCurrentSummary();
    setKbFocusKey(null);

    if (autoNext && evaluation.isCorrect && currentIndex < questions.length - 1) {
      setIsAutoNavigating(true);
      setTimeout(() => {
        setCurrentIndex((prev) => prev + 1);
        setIsAutoNavigating(false);
      }, 800);
    }
  };

  const handleSelect = (key) => {
    if (currentIsEssay) return;
    if (isMemorizeMode || hasAnswered || isAutoNavigating || !currentQuestion) return;

    if (!currentIsMultiple) {
      saveAnswerRecord([key]);
      return;
    }

    setDraftSelections((prev) => {
      const existing = extractAnswerKeys(prev[currentQuestion.id]);
      const exists = existing.includes(key);
      const nextKeys = exists
        ? existing.filter((item) => item !== key)
        : [...existing, key];

      return {
        ...prev,
        [currentQuestion.id]: serializeAnswerKeys(nextKeys),
      };
    });
  };

  const handleSubmitMultiple = () => {
    if (currentIsEssay) return;
    if (isMemorizeMode || hasAnswered || isAutoNavigating || !currentIsMultiple) return;
    if (currentDraftKeys.length === 0) {
      showToast("请先选择答案");
      return;
    }
    saveAnswerRecord(currentDraftKeys);
  };

  useEffect(() => {
    let cancelled = false;
    const questionId = currentQuestion?.id;

    const loadLocalAiExplanation = async () => {
      if (!showAnswer || !questionId || hasBuiltInExplanation) return;
      if (currentAiExplanation || currentAiLoading) return;

      try {
        const cached = await DB.getAiExplanation(questionId);
        if (currentIsEssay && cached?._clientCacheVersion !== AI_EXPLANATION_CACHE_VERSION) {
          return;
        }
        if (!cancelled && cached) {
          updateAiState(questionId, {
            status: "done",
            error: "",
            explanation: cached,
            liveExpanded: false,
          });
        }
      } catch {
        // ignore local cache read failure
      }
    };

    void loadLocalAiExplanation();

    return () => {
      cancelled = true;
    };
  }, [
    showAnswer,
    currentQuestion?.id,
    currentIsEssay,
    hasBuiltInExplanation,
    currentAiExplanation,
    currentAiLoading,
  ]);

  const handleGenerateAiExplanation = async () => {
    const questionId = currentQuestion?.id;
    if (!questionId || currentAiLoading || currentAiExplanation) return;
    if (aiControllersRef.current.has(questionId)) return;

    const payload = {
      questionId,
      subjectName: params?.subject?.title || "",
      chapterName: currentChapterTitle || "",
      questionText: currentQuestion.text || "",
      options: currentQuestion.options || {},
      questionType: currentIsEssay ? "essay" : "choice",
      referenceAnswer: currentIsEssay
        ? currentEssayAnswer
        : serializeAnswerKeys(extractAnswerKeys(currentQuestion.answer)),
    };

    const controller = new AbortController();
    aiControllersRef.current.set(questionId, controller);
    updateAiState(questionId, {
      status: "loading",
      error: "",
      explanation: null,
      reasoning: "",
      rawAnswer: "",
      liveExpanded: true,
    });

    try {
      await streamAiExplanation(payload, {
        signal: controller.signal,
        onEvent: (evt) => {
          if (!evt?.type) return;

          if (evt.type === "reasoning") {
            const delta = String(evt?.data?.delta || evt?.data || "");
            if (!delta) return;
            updateAiState(questionId, (prev) => ({
              ...prev,
              status: "streaming",
              reasoning: `${prev.reasoning || ""}${delta}`,
              liveExpanded: true,
            }));
            return;
          }

          if (evt.type === "content") {
            const delta = String(evt?.data?.delta || evt?.data || "");
            if (!delta) return;
            updateAiState(questionId, (prev) => ({
              ...prev,
              status: "streaming",
              rawAnswer: `${prev.rawAnswer || ""}${delta}`,
            }));
            return;
          }

          if (evt.type === "done") {
            const finalData = evt?.data?.data || evt?.data || null;
            if (!finalData) return;
            const finalDataWithVersion = {
              ...finalData,
              _clientCacheVersion: AI_EXPLANATION_CACHE_VERSION,
            };

            updateAiState(questionId, (prev) => ({
              ...prev,
              status: "done",
              error: "",
              explanation: finalDataWithVersion,
            }));

            void DB.saveAiExplanation(questionId, finalDataWithVersion).catch(() => false);

            if (currentQuestionIdRef.current && currentQuestionIdRef.current !== questionId) {
              showToast("AI回答已完成");
            }
            return;
          }

          if (evt.type === "error") {
            const message = String(evt?.data?.message || evt?.data || "AI解析生成失败");
            updateAiState(questionId, (prev) => ({
              ...prev,
              status: "error",
              error: message,
            }));

            if (currentQuestionIdRef.current && currentQuestionIdRef.current !== questionId) {
              showToast("AI解析生成失败");
            }
          }
        },
      });
    } catch (e) {
      if (controller.signal.aborted) return;
      const message = e?.message || "AI解析生成失败";
      updateAiState(questionId, (prev) => ({
        ...prev,
        status: "error",
        error: message,
      }));
      showToast(message);
    } finally {
      aiControllersRef.current.delete(questionId);
    }
  };

  const toggleAiReasoning = () => {
    if (!currentQuestion?.id) return;
    updateAiState(currentQuestion.id, (prev) => ({
      ...prev,
      liveExpanded: !prev.liveExpanded,
    }));
  };

  const handleClearChapter = async () => {
    if (!confirm("确定要清除本章的所有刷题记录吗？")) return;

    const ids = questions.map((q) => q.id);

    await DB.clearRecords(ids);
    await trackProgressDeletes(ids);

    setAnswers({});
    setDraftSelections({});
    setCurrentIndex(0);
    setKbFocusKey(null);
    setShowDirectory(false);
    queueCurrentSummary();
  };

  const goNext = () => {
    persistCurrentRootEdit();
    setKbFocusKey(null);
    if (currentIndex < questions.length - 1) setCurrentIndex((i) => i + 1);
  };

  const goPrev = () => {
    persistCurrentRootEdit();
    setKbFocusKey(null);
    if (currentIndex > 0) setCurrentIndex((i) => i - 1);
  };

  keyboardStateRef.current = {
    isAutoNavigating,
    showDirectory,
    currentQuestion,
    showAnswer,
    kbFocusKey,
    currentIsMultiple,
    goNext,
    goPrev,
    handleBack,
    handleSelect,
    handleSubmitMultiple,
  };

  const jumpTo = (index) => {
    persistCurrentRootEdit();
    setCurrentIndex(index);
    setShowDirectory(false);
  };

  const toggleCopyWithAnswer = () => {
    setCopyWithAnswer((enabled) => {
      const nextEnabled = !enabled;
      showToast(`含答案复制${nextEnabled ? "开" : "关"}`);
      return nextEnabled;
    });
  };

  const toggleFavorite = () => {
    if (!currentQuestion?.id) return;

    const nextStarred = !currentStarred;
    const record = {
      id: currentQuestion.id,
      selected: currentRecord?.selected ?? "",
      isCorrect: currentRecord?.isCorrect ?? (currentIsEssay && !hasImportedEssayAnswer),
      isPartial: !!currentRecord?.isPartial,
      starred: nextStarred,
      timestamp: Date.now(),
    };

    setAnswers((prev) => ({
      ...prev,
      [currentQuestion.id]: record,
    }));

    void DB.saveRecord(record);
    void trackProgressUpsert(record);
    queueCurrentSummary();
    showToast(nextStarred ? "收藏成功！" : "取消收藏");

    if (normalizedFilter === "star" && !nextStarred) {
      setQuestions((prev) => prev.filter((item) => item.id !== currentQuestion.id));
      setCurrentIndex((idx) => Math.max(0, Math.min(idx, questions.length - 2)));
    }
  };

  const handleCopy = async () => {
    if (!currentQuestion) return;

    const optText = Object.entries(currentQuestion.options || {})
      .map(([k, v]) => `${k}. ${v}`)
      .join("\n");
    let fullText = optText ? `${currentQuestion.text}\n\n${optText}` : currentQuestion.text;

    if (copyWithAnswer && isEssayQuestion(currentQuestion)) {
      const essayAnswer = normalizeDisplayText(currentQuestion.answer);
      if (essayAnswer) fullText += `\n\n参考答案：\n${essayAnswer}`;
    } else if (copyWithAnswer) {
      const myRecord = answers[currentQuestion.id];
      const myAns = myRecord ? serializeAnswerKeys(extractAnswerKeys(myRecord.selected)) : "未作答";
      const statusSuffix =
        !myRecord
          ? ""
          : myRecord.isCorrect
            ? " (正确)"
            : getRecordStatus(currentQuestion, myRecord) === "partial"
              ? " (漏选)"
              : " (错误)";
      fullText += `\n\n标准答案：${serializeAnswerKeys(extractAnswerKeys(currentQuestion.answer))}    我的答案：${myAns}${statusSuffix}`;
    }

    const ok = await copyTextRobust(fullText);
    if (ok) {
      showToast(copyWithAnswer ? "✅ 已复制 (含答案)" : "✅ 已复制");
      return;
    }

    showToast("复制失败，请长按后手动复制");
  };

  useEffect(() => {
    const isTypingTarget = (el) => {
      if (!el) return false;
      const tag = el.tagName?.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
    };

    const handleKeyDown = (e) => {
      const {
        isAutoNavigating,
        showDirectory,
        currentQuestion,
        showAnswer,
        kbFocusKey,
        currentIsMultiple,
        goNext,
        goPrev,
        handleBack,
        handleSelect,
        handleSubmitMultiple,
      } = keyboardStateRef.current;

      if (isAutoNavigating) return;
      if (isTypingTarget(e.target)) return;

      if (showDirectory) {
        if (e.key === "Escape") {
          e.preventDefault();
          setShowDirectory(false);
        }
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        void handleBack();
        return;
      }

      if (e.key === "ArrowLeft") {
        goPrev();
        return;
      }

      if (e.key === "ArrowRight") {
        goNext();
        return;
      }

      if (!currentQuestion) return;

      const optionKeys = Object.keys(currentQuestion.options || {}).sort();
      if (optionKeys.length === 0) return;

      const upperKey = String(e.key || "").toUpperCase();
      if (!showAnswer && optionKeys.includes(upperKey)) {
        e.preventDefault();
        setKbFocusKey(upperKey);
        handleSelect(upperKey);
        return;
      }

      if (showAnswer) return;

      const move = (dir) => {
        if (!kbFocusKey) {
          setKbFocusKey(dir === 1 ? optionKeys[0] : optionKeys[optionKeys.length - 1]);
          return;
        }
        const idx = optionKeys.indexOf(kbFocusKey);
        const next = (idx + dir + optionKeys.length) % optionKeys.length;
        setKbFocusKey(optionKeys[next]);
      };

      if (e.key === "ArrowDown") {
        e.preventDefault();
        move(+1);
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        move(-1);
        return;
      }

      if (currentIsMultiple && e.key === "Enter" && e.ctrlKey) {
        e.preventDefault();
        handleSubmitMultiple();
        return;
      }

      if (e.key === "Enter" || e.key === " ") {
        if (!kbFocusKey) return;
        e.preventDefault();
        handleSelect(kbFocusKey);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (!rootEditDirty) return;

    const handleBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [rootEditDirty]);

  const getOptionClass = (key) => {
    const base = "p-4 rounded-lg border cursor-pointer transition-all flex items-start gap-2 mb-3 ";

    if (!showAnswer) {
      const focus =
        kbFocusKey === key ? " ring-2 ring-blue-500 ring-offset-2 border-blue-400 " : "";

      if (currentIsMultiple && currentDraftKeys.includes(key)) {
        return (
          base +
          "bg-blue-50 border-blue-500 text-blue-800 font-medium hover:bg-blue-100" +
          focus
        );
      }

      return base + "bg-white border-gray-200 hover:border-blue-400 hover:bg-blue-50 text-gray-700" + focus;
    }

    const { selectedKeys, answerKeys } = currentEval;
    const isSelected = selectedKeys.includes(key);
    const isCorrectOption = answerKeys.includes(key);
    const isMissedCorrect = !isSelected && isCorrectOption;

    if (isSelected && isCorrectOption) {
      return base + "bg-green-50 border-green-500 text-green-800 font-medium";
    }

    if (isSelected && !isCorrectOption) {
      return base + "bg-red-50 border-red-500 text-red-800 font-medium";
    }

    // 单选题：正确答案仍然显示绿色（保持原方案）
    if (!currentIsMultiple && isCorrectOption) {
      return base + "bg-green-50 border-green-500 text-green-800 font-medium";
    }

    // 多选题：漏选的正确项才显示黄色
    if (currentIsMultiple && isMissedCorrect) {
      return base + "bg-amber-50 border-amber-500 text-amber-800 font-medium";
    }
    
    return base + "bg-gray-50 border-gray-200 opacity-60 text-gray-500";
  };

  const myAnswerText = hasAnswered
    ? serializeAnswerKeys(currentEval.selectedKeys)
    : currentIsMultiple && currentDraftKeys.length > 0
      ? serializeAnswerKeys(currentDraftKeys)
      : "未作答";
  const contentWidthClass = currentIsEssay
    ? "mx-auto w-full px-4 md:px-10 md:max-w-[calc(100vw-10rem)] 2xl:max-w-[calc(100vw-11rem)]"
    : "max-w-3xl mx-auto w-full px-4";
  const hasRenderableQuestions = !loading && questions.length > 0;

  return (
    <div className="min-h-screen flex flex-col bg-gray-50 relative">
      <div className="h-[57px] shrink-0" aria-hidden="true" />

      <div className="fixed inset-x-0 top-0 z-40 border-b border-gray-200 bg-white/95 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-white/85">
        <div className="flex min-h-14 items-center justify-between gap-3 px-4 py-2">
          <button
            onClick={handleBack}
            className="shrink-0 rounded-full p-1 text-gray-600 transition-colors hover:bg-gray-100"
            aria-label="返回"
          >
            <ChevronLeft size={24} />
          </button>

          <div className="min-w-0 flex-1 px-1 text-center">
            <div className="text-lg font-bold leading-none text-gray-800 whitespace-nowrap">
              {hasRenderableQuestions ? `${currentIndex + 1} / ${questions.length}` : `0 / ${questions.length}`}
            </div>
          </div>

          <div className="shrink-0 flex items-center gap-1">
            <button
              onClick={() => setAutoNext((v) => !v)}
              className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors whitespace-nowrap ${
                autoNext
                  ? "bg-blue-50 text-blue-600 hover:bg-blue-100"
                  : "text-gray-600 hover:bg-gray-100"
              }`}
            >
              {autoNext ? (
                <PlayCircle size={16} className="shrink-0" />
              ) : (
                <div className="w-4 h-4 rounded-full border-2 border-gray-400 shrink-0"></div>
              )}
              <span className="leading-none">{autoNext ? "自动切题" : "手动切题"}</span>
            </button>
          </div>
        </div>
      </div>

      <div className="fixed right-0 top-1/2 z-30 flex -translate-y-1/2 flex-col items-end gap-3 pointer-events-none">
        <button
          onClick={toggleFavorite}
          title={currentStarred ? "取消收藏" : "收藏"}
          aria-label={currentStarred ? "取消收藏" : "收藏"}
          className={`pointer-events-auto p-3 rounded-l-xl shadow-[0_4px_12px_rgba(0,0,0,0.1)] border border-r-0 transition-all hover:pr-5 active:scale-95 group relative ${
            currentStarred
              ? "bg-blue-50 text-blue-600 border-blue-200 opacity-90"
              : "bg-white text-gray-400 border-gray-200 opacity-40 hover:opacity-100"
          }`}
        >
          <Star size={20} className={currentStarred ? "fill-current" : ""} />
        </button>
        <button
          onClick={handleCopy}
          onContextMenu={(e) => {
            e.preventDefault();
            toggleCopyWithAnswer();
          }}
          title="左键复制 / 右键切换含答案"
          className={`pointer-events-auto p-3 rounded-l-xl shadow-[0_4px_12px_rgba(0,0,0,0.1)] border border-r-0 transition-all hover:pr-5 active:scale-95 group relative ${
            copyWithAnswer
              ? "bg-blue-50 text-blue-600 border-blue-200 opacity-90"
              : "bg-white text-gray-400 border-gray-200 opacity-40 hover:opacity-100"
          }`}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
          </svg>
        </button>
      </div>


      {normalizedFilter !== "all" && (
        <div className={`${contentWidthClass} pt-3`}>
          <div className="px-3 py-2 rounded-xl border border-amber-200 bg-amber-50 text-amber-700 text-sm font-bold text-center">
            {modeTextMap[normalizedFilter]}
          </div>
        </div>
      )}

      <main
        className={`flex-1 overflow-y-auto py-4 pb-36 ${contentWidthClass}`}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {loading ? (
          <div className="p-8 text-center">正在加载题目...</div>
        ) : questions.length === 0 ? (
          <div className="p-8 text-center text-gray-500">这里没有题目 (可能被筛选掉了)</div>
        ) : (
        <div className="mb-6 fade-in" key={currentQuestion.id}>
          <div className="flex items-center gap-2 mb-3">
            <span
              className={`px-2.5 py-1 rounded-full text-xs font-bold ${
                currentIsEssay
                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                  : currentIsMultiple
                  ? "bg-purple-50 text-purple-700 border border-purple-200"
                  : "bg-sky-50 text-sky-700 border border-sky-200"
              }`}
            >
              {currentIsEssay ? "大题" : currentIsMultiple ? "多选题" : "单选题"}
            </span>
            {currentIsMultiple && !showAnswer && (
              <span className="text-xs text-gray-500">
                点选可多选/取消；Ctrl + Enter 提交
              </span>
            )}
          </div>

          {currentIsEssay ? (
            rootEditorActive ? (
              <div className="mb-6 space-y-5">
                <div className="flex items-center justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50/60 px-3 py-2">
                  <div className="text-xs font-bold text-blue-700">root 可直接编辑大题正文</div>
                  <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-blue-700">本地实时生效</span>
                  </div>
                </div>

                <InlineMarkdownEditor
                    value={rootQuestionText}
                    onChange={(value) =>
                      applyRootQuestionDraft({
                        text: value || "",
                        answer: rootAnswerText,
                      })
                    }
                    placeholder="输入题干"
                    className="text-lg leading-relaxed text-gray-800"
                  />
              </div>
            ) : (
              <div className="mb-6 text-lg leading-relaxed text-gray-800">
                <MarkdownText>{currentQuestion.text}</MarkdownText>
              </div>
            )
          ) : (
            <div className="text-lg font-bold text-gray-800 leading-relaxed mb-6 select-text">
              <MarkdownText>{currentQuestion.text.replace(/^\d+\.\s*/, "")}</MarkdownText>
            </div>
          )}

          <div>
            {Object.entries(currentQuestion.options || {}).map(([key, val]) => (
              <div key={key} onClick={() => handleSelect(key)} className={getOptionClass(key)}>
                <div className="font-bold min-w-[24px]">{key}.</div>
                <div className="leading-relaxed select-text">
                  <MarkdownText>{val}</MarkdownText>
                </div>
              </div>
            ))}
          </div>

          {currentIsEssay && (hasImportedEssayAnswer || rootEditorActive) && (
            <div className="mt-5">
              {!rootEditorActive && !isImportedEssayAnswerVisible ? (
                <Button
                  onClick={() =>
                    setEssayAnswerVisible((prev) => ({
                      ...prev,
                      [currentQuestion.id]: true,
                    }))
                  }
                >
                  显示答案
                </Button>
              ) : (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <div className="mb-2 font-bold text-emerald-800">参考答案</div>
                  {rootEditorActive ? (
                    <InlineMarkdownEditor
                      value={rootAnswerText}
                      onChange={(value) =>
                        applyRootQuestionDraft({
                          text: rootQuestionText,
                          answer: value || "",
                        })
                      }
                      placeholder="输入参考答案"
                      className="text-base leading-relaxed text-gray-700"
                    />
                  ) : (
                    <div className="text-lg leading-relaxed text-gray-700">
                      <MarkdownText>{currentEssayAnswer}</MarkdownText>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {currentIsMultiple && !showAnswer && (
            <div className="mt-5 flex flex-col items-center gap-3">
              <Button
                onClick={handleSubmitMultiple}
                disabled={currentDraftKeys.length === 0}
                className="min-w-[160px]"
              >
                提交答案
              </Button>
              <div className="text-xs text-gray-500 text-center">
                当前已选：{myAnswerText}
              </div>
            </div>
          )}

          {showAnswer && !currentIsEssay && (
            <div className="mt-6 rounded-xl border border-gray-200 bg-white p-4 space-y-2 shadow-sm">
              <div className="text-sm text-gray-700">
                <span className="font-bold text-gray-900">标准答案：</span>
                {serializeAnswerKeys(currentEval.answerKeys)}
              </div>
              <div className="text-sm text-gray-700">
                <span className="font-bold text-gray-900">我的答案：</span>
                {serializeAnswerKeys(currentEval.selectedKeys) || "未作答"}
              </div>
              <div className="text-sm">
                <span className="font-bold text-gray-900">结果：</span>
                {currentStatus === "correct" && <span className="text-green-700 font-bold">正确</span>}
                {currentStatus === "partial" && <span className="text-amber-700 font-bold">漏选</span>}
                {currentStatus === "wrong" && <span className="text-red-700 font-bold">错误</span>}
              </div>
            </div>
          )}

          {showAnswer && (
            <div className="mt-8 animate-in fade-in slide-in-from-bottom-4 duration-300 space-y-4">
              {currentIsMultiple && (
                <div className="flex flex-wrap gap-3 text-xs text-gray-600">
                  <span className="flex items-center gap-1.5">
                    <div className="w-3 h-3 bg-green-100 border border-green-200 rounded"></div>
                    选对项
                  </span>
                  <span className="flex items-center gap-1.5">
                    <div className="w-3 h-3 bg-amber-100 border border-amber-200 rounded"></div>
                    漏选项
                  </span>
                  <span className="flex items-center gap-1.5">
                    <div className="w-3 h-3 bg-red-100 border border-red-200 rounded"></div>
                    错选项
                  </span>
                </div>
              )}

              <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                <div className="flex items-center gap-2 font-bold text-yellow-800 mb-2">
                  <BookOpen size={16} /> 参考解析
                </div>

                {hasBuiltInExplanation ? (
                  <MarkdownText className="text-sm text-gray-700 leading-relaxed">
                    {currentQuestion.explanation}
                  </MarkdownText>
                ) : (
                  <div className="space-y-3">
                    <div className="text-sm text-gray-600 leading-relaxed">
                      本题暂无参考解析，可生成 AI 解析。
                    </div>

                    {!currentAiExplanation && !currentAiLoading && !currentAiError && (
                      <div className="space-y-2">
                        <Button onClick={handleGenerateAiExplanation}>生成AI解析</Button>
                        <div className="text-xs text-gray-500">
                          首次生成会实时展示 AI 过程内容（已做清洗）；切到其他题后仍会继续生成，完成后会提醒你。
                        </div>
                      </div>
                    )}

                    {currentAiLoading && (
                      <div className="space-y-3 rounded-lg border border-blue-200 bg-blue-50/80 p-3">
                        <div className="flex items-center justify-between gap-3">
                          <div className="text-sm font-bold text-blue-800">AI正在生成解析</div>
                          <div className="text-xs text-blue-600">切题不中断，完成会提醒</div>
                        </div>

                        <div className="rounded-lg border border-blue-200 bg-white/90 p-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="text-sm font-bold text-gray-800">AI思考过程</div>
                            <button
                              type="button"
                              onClick={toggleAiReasoning}
                              className="text-xs text-blue-600 hover:text-blue-700"
                            >
                              {currentAiState.liveExpanded ? "收起" : "展开"}
                            </button>
                          </div>

                          {currentAiState.liveExpanded && (
                            <div className="mt-2 text-sm text-gray-700 leading-relaxed whitespace-pre-wrap select-text max-h-64 overflow-y-auto">
                              {currentAiReasoningDisplay || "正在分析题目与参考答案，请稍候..."}
                            </div>
                          )}
                        </div>

                        <div className="text-xs text-blue-700">
                          {currentAiState.rawAnswer
                            ? currentIsEssay ? "正在整理参考答案..." : "正在整理最终解析..."
                            : "正在生成中，首次生成可能会稍慢。"}
                        </div>
                      </div>
                    )}

                    {currentAiError && !currentAiExplanation && (
                      <div className="space-y-2">
                        <div className="text-sm text-red-600">{currentAiError}</div>
                        <Button onClick={handleGenerateAiExplanation}>再次尝试</Button>
                      </div>
                    )}

                    {currentAiExplanation && (
                      <div className="space-y-3 rounded-lg border border-yellow-300 bg-white/80 p-3">
                        <div className="text-sm font-bold text-gray-800">AI解析</div>

                        {currentAiState.reasoning && (
                          <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3">
                            <div className="flex items-center justify-between gap-3">
                              <div className="text-sm font-bold text-blue-800">本次生成思考过程</div>
                              <button
                                type="button"
                                onClick={toggleAiReasoning}
                                className="text-xs text-blue-600 hover:text-blue-700"
                              >
                                {currentAiState.liveExpanded ? "收起" : "展开"}
                              </button>
                            </div>
                            {currentAiState.liveExpanded && (
                              <div className="mt-2 text-sm text-gray-700 leading-relaxed whitespace-pre-wrap select-text max-h-64 overflow-y-auto">
                                {currentAiReasoningDisplay}
                              </div>
                            )}
                          </div>
                        )}

                        {currentAiExplanation.summary && (
                          currentIsEssay ? (
                            <div className="text-sm">
                              <MarkdownText>{currentAiExplanation.summary}</MarkdownText>
                            </div>
                          ) : (
                            <div className="text-sm text-gray-700 leading-relaxed whitespace-pre-wrap select-text">
                              {currentAiExplanation.summary}
                            </div>
                          )
                        )}

                        {!currentIsEssay && (
                        <div className="text-sm rounded-lg bg-slate-50 border border-slate-200 p-3 text-gray-700">
                          <div>
                            <span className="font-bold text-gray-900">参考答案校验：</span>
                            {currentAiExplanation?.reference_answer_check?.is_reference_answer_correct === false
                              ? "参考答案可能有误"
                              : "参考答案基本可信"}
                          </div>
                          {currentAiExplanation?.reference_answer_check?.correct_answer && (
                            <div className="mt-1">
                              <span className="font-bold text-gray-900">AI判断答案：</span>
                              {currentAiExplanation.reference_answer_check.correct_answer}
                            </div>
                          )}
                          {currentAiExplanation?.reference_answer_check?.reason && (
                            <div className="mt-1 whitespace-pre-wrap select-text">
                              <span className="font-bold text-gray-900">说明：</span>
                              {currentAiExplanation.reference_answer_check.reason}
                            </div>
                          )}
                        </div>
                        )}

                        {!currentIsEssay && Array.isArray(currentAiExplanation.options) && currentAiExplanation.options.length > 0 && (
                          <div className="space-y-2">
                            {currentAiExplanation.options.map((item) => (
                              <div
                                key={item.key}
                                className="rounded-lg border border-gray-200 bg-white p-3"
                              >
                                <div className="text-sm font-bold text-gray-900">
                                  {item.key}. {item.judgement}
                                </div>
                                <div className="mt-1 text-sm text-gray-700 leading-relaxed whitespace-pre-wrap select-text">
                                  {item.reason}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <QuestionComments questionId={currentQuestion.id} />
            </div>
          )}
        </div>
        )}
      </main>

      {hasRenderableQuestions && (
      <div className={`bg-white border-t border-gray-200 fixed bottom-0 left-0 right-0 px-3 py-3 ${currentIsEssay ? "w-full md:max-w-[calc(100vw-10rem)] 2xl:max-w-[calc(100vw-11rem)]" : "max-w-3xl"} mx-auto z-20 flex justify-between items-center shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)]`}>
        <Button
          variant="ghost"
          onClick={goPrev}
          disabled={currentIndex === 0}
          className="flex-1 min-w-0 justify-center text-sm sm:text-base"
        >
          <ChevronLeft size={18} className="mr-1 shrink-0" />
          <span className="whitespace-nowrap">上一题</span>
        </Button>

        <div className="w-px h-6 bg-gray-200 mx-2 shrink-0"></div>

        <Button
          variant="ghost"
          onClick={() => setShowDirectory(true)}
          className="flex-1 min-w-0 justify-center text-gray-500 text-sm sm:text-base"
        >
          <List size={20} className="shrink-0" />
        </Button>

        <div className="w-px h-6 bg-gray-200 mx-2 shrink-0"></div>

        <Button
          onClick={goNext}
          disabled={currentIndex === questions.length - 1}
          className="flex-1 min-w-0 justify-center text-sm sm:text-base"
        >
          <span className="whitespace-nowrap">下一题</span>
          <ChevronRight size={18} className="ml-1 shrink-0" />
        </Button>
      </div>
      )}

      {hasRenderableQuestions && showDirectory && (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/20 backdrop-blur-[2px] animate-in fade-in duration-200"
          onClick={() => setShowDirectory(false)}
        >
          <div
            className="bg-white rounded-t-2xl shadow-2xl w-full max-h-[85vh] flex flex-col animate-in slide-in-from-bottom duration-300"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="h-12 border-b border-gray-200 flex items-center justify-between px-4 bg-gray-50 rounded-t-2xl">
              <h2 className="font-bold text-gray-800">题目目录 ({questions.length})</h2>
              <button
                onClick={() => setShowDirectory(false)}
                className="p-2 text-gray-500 hover:bg-gray-200 rounded-full"
              >
                <X size={24} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <div className="grid grid-cols-5 gap-3">
                {questions.map((q, idx) => {
                  const rec = answers[q.id];
                  const status = getRecordStatus(q, rec);
                  let bgClass = "bg-gray-100 text-gray-600 border-transparent";
                  if (status === "essay") {
                    bgClass = "bg-emerald-50 text-emerald-700 border-emerald-200";
                  } else if (status === "correct") {
                    bgClass = "bg-green-100 text-green-700 border-green-200";
                  } else if (status === "partial") {
                    bgClass = "bg-amber-100 text-amber-700 border-amber-200";
                  } else if (status === "wrong") {
                    bgClass = "bg-red-100 text-red-700 border-red-200";
                  }
                  const currentClass = idx === currentIndex ? "ring-2 ring-blue-500 ring-offset-2" : "";
                  return (
                    <button
                      key={q.id}
                      onClick={() => jumpTo(idx)}
                      className={`h-12 rounded-lg font-bold text-sm flex items-center justify-center border ${bgClass} ${currentClass}`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="p-4 border-t border-gray-200 bg-gray-50 flex items-center justify-between">
              <div className="flex gap-3 text-xs text-gray-500 flex-wrap">
                <span className="flex items-center gap-1">
                  <div className="w-3 h-3 bg-green-100 border border-green-200 rounded"></div> 正确
                </span>
                <span className="flex items-center gap-1">
                  <div className="w-3 h-3 bg-amber-100 border border-amber-200 rounded"></div> 漏选
                </span>
                <span className="flex items-center gap-1">
                  <div className="w-3 h-3 bg-red-100 border border-red-200 rounded"></div> 错误
                </span>
                <span className="flex items-center gap-1">
                  <div className="w-3 h-3 bg-emerald-50 border border-emerald-200 rounded"></div> 大题
                </span>
              </div>
              <Button variant="danger" className="text-xs px-3 py-1" onClick={handleClearChapter}>
                <Trash2 size={14} className="mr-1" /> 清除记录
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
