import { replaceRootQuestionSource } from "./rootQuestionEdit";

const STORAGE_KEY = "root_question_edit_queue_v1";

const getSubjectKey = (subject = {}) =>
  String(subject?.subscribeId || subject?.id || "").trim();

const readAll = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

const writeAll = (data) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data || {}));
  window.dispatchEvent(new CustomEvent("root-question-edits-changed"));
};

export const getRootEditQueue = (subject) => {
  const key = getSubjectKey(subject);
  if (!key) return [];
  const all = readAll();
  return Array.isArray(all[key]) ? all[key] : [];
};

export const queueRootQuestionEdit = (subject, currentQuestion, nextQuestion) => {
  const key = getSubjectKey(subject);
  if (!key || !currentQuestion?.id || !nextQuestion) return [];

  const all = readAll();
  const list = Array.isArray(all[key]) ? [...all[key]] : [];
  const existingIndex = list.findIndex((item) => item.questionId === currentQuestion.id);
  const existing = existingIndex >= 0 ? list[existingIndex] : null;

  const item = {
    ...(existing || {}),
    questionId: currentQuestion.id,
    questionType: nextQuestion.type || (nextQuestion.isEssay ? "essay" : "choice"),
    bankDir: nextQuestion.bankDir || subject?.bankDir || "",
    sourceFile: nextQuestion.sourceFile || "",
    text: String(nextQuestion.text || ""),
    answer: String(nextQuestion.answer || ""),
    originalText:
      existing?.originalText !== undefined
        ? existing.originalText
        : String(currentQuestion.text || ""),
    originalAnswer:
      existing?.originalAnswer !== undefined
        ? existing.originalAnswer
        : String(currentQuestion.answer || ""),
    updatedAt: Date.now(),
  };

  if (existingIndex >= 0) {
    list[existingIndex] = item;
  } else {
    list.push(item);
  }

  all[key] = list;
  writeAll(all);
  return list;
};

export const clearRootEditQueue = (subject) => {
  const key = getSubjectKey(subject);
  if (!key) return;
  const all = readAll();
  delete all[key];
  writeAll(all);
};

export const uploadRootEditQueue = async (subject) => {
  const list = getRootEditQueue(subject);
  for (const item of list) {
    await replaceRootQuestionSource({
      bankDir: item.bankDir || subject?.bankDir || "",
      sourceFile: item.sourceFile || "",
      questionId: item.questionId,
      questionType: item.questionType || "essay",
      text: item.text || "",
      answer: item.answer || "",
      originalText: item.originalText || "",
      originalAnswer: item.originalAnswer || "",
    });
  }
  clearRootEditQueue(subject);
  return list.length;
};

export const discardRootEditQueue = (subject) => {
  const count = getRootEditQueue(subject).length;
  clearRootEditQueue(subject);
  return count;
};
