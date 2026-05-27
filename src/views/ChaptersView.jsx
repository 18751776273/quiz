import { useState, useCallback, useEffect, useMemo } from "react";
import { Header, HeaderActionButton, Card, Button, Settings, PlayCircle, Save, X } from "../components/ui";
import { DB } from "../lib/db";
import { getLocalLibraryItem, queueLibraryQuizStateMerge } from "../lib/librarySync";
import {
    clearRootEditQueue,
    getRootEditQueue,
    uploadRootEditQueue,
} from "../lib/rootEditQueue";
import { getCurrentUser, isRootUser } from "../lib/pb";

const getDefaultStartModeByFilter = (filter) => {
    return filter === "all" || filter === "memorize" ? "resume" : "first";
};

const getDefaultQuizConfig = () => ({
    filter: "all",
    startMode: "resume",
    includeChoice: true,
    includeEssay: true,
    shuffleQ: false,
    shuffleO: false,
    filterConfigs: {
        all: { startMode: "resume", includeChoice: true, includeEssay: true },
        memorize: { startMode: "resume", includeChoice: true, includeEssay: true },
        error: { startMode: "first", includeChoice: true, includeEssay: true },
        star: { startMode: "first", includeChoice: true, includeEssay: true }
    },
    lastFilter: "all"
});

const getSubjectConfigKey = (subjectId) => `quiz_cfg_${subjectId}`;

const sanitizeFilterId = (filter) => {
    const raw = String(filter || "all").trim();
    if (raw === "todo") return "memorize";
    if (["all", "memorize", "error", "star"].includes(raw)) return raw;
    return "all";
};

const normalizeFilterConfig = (filter, cfg = {}) => {
    const includeChoice = cfg.includeChoice === false ? false : true;
    const includeEssay = cfg.includeEssay === false ? false : true;
    return {
        startMode: cfg.startMode || getDefaultStartModeByFilter(filter),
        includeChoice: includeChoice || !includeEssay,
        includeEssay,
    };
};

const buildConfigFromSources = (subjectId, localRaw, remoteState) => {
    const defaults = getDefaultQuizConfig();
    let parsed = {};

    if (localRaw) {
        try {
            parsed = JSON.parse(localRaw) || {};
        } catch {
            parsed = {};
        }
    }

    const merged = {
        ...defaults,
        ...parsed,
        filterConfigs: {
            ...defaults.filterConfigs,
            ...(parsed.filterConfigs || {}),
            ...(remoteState?.filterConfigs || {}),
        },
    };

    if (remoteState && typeof remoteState === "object") {
        if (typeof remoteState.shuffleQ === "boolean") merged.shuffleQ = remoteState.shuffleQ;
        if (typeof remoteState.shuffleO === "boolean") merged.shuffleO = remoteState.shuffleO;
        if (remoteState.lastFilter) merged.lastFilter = sanitizeFilterId(remoteState.lastFilter);
    }

    const normalizedFilterConfigs = {};
    Object.entries(merged.filterConfigs || {}).forEach(([filter, cfg]) => {
        const safeFilter = sanitizeFilterId(filter);
        normalizedFilterConfigs[safeFilter] = normalizeFilterConfig(safeFilter, cfg);
    });

    const currentFilter = sanitizeFilterId(merged.lastFilter || merged.filter || "all");
    const currentFilterConfig = normalizeFilterConfig(
        currentFilter,
        normalizedFilterConfigs[currentFilter]
    );
    const result = {
        ...merged,
        filterConfigs: normalizedFilterConfigs,
        filter: currentFilter,
        lastFilter: currentFilter,
        startMode: currentFilterConfig.startMode,
        includeChoice: currentFilterConfig.includeChoice,
        includeEssay: currentFilterConfig.includeEssay,
    };

    if (subjectId) {
        const toSave = {
            shuffleQ: result.shuffleQ,
            shuffleO: result.shuffleO,
            lastFilter: result.filter,
            filterConfigs: {
                ...result.filterConfigs,
                [result.filter]: {
                    startMode: result.startMode,
                    includeChoice: result.includeChoice,
                    includeEssay: result.includeEssay,
                },
            },
        };
        localStorage.setItem(getSubjectConfigKey(subjectId), JSON.stringify(toSave));
    }

    return result;
};

export const ChaptersView = ({ params, onNavigate, onBack }) => {
    const subject = params.subject;
    const rootUser = isRootUser(getCurrentUser());
    const [sortDesc, setSortDesc] = useState(() => localStorage.getItem('pref_sort_desc') === 'true');
    const [stats, setStats] = useState({});
    const [showSettings, setShowSettings] = useState(false);
    const [showSavePrompt, setShowSavePrompt] = useState(false);
    const [rootSaving, setRootSaving] = useState(false);
    const [pendingRootEdits, setPendingRootEdits] = useState(() => getRootEditQueue(subject));
    const [kbFocusIndex, setKbFocusIndex] = useState(null);

    const [quizConfig, setQuizConfig] = useState(() => {
        if (!subject?.id) return getDefaultQuizConfig();
        return buildConfigFromSources(subject.id, localStorage.getItem(getSubjectConfigKey(subject.id)), null);
    });

    useEffect(() => {
        localStorage.setItem('pref_sort_desc', String(sortDesc));
    }, [sortDesc]);

    useEffect(() => {
        const refresh = () => setPendingRootEdits(getRootEditQueue(subject));
        refresh();
        window.addEventListener("root-question-edits-changed", refresh);
        window.addEventListener("focus", refresh);
        return () => {
            window.removeEventListener("root-question-edits-changed", refresh);
            window.removeEventListener("focus", refresh);
        };
    }, [subject]);

    useEffect(() => {
        if (!subject) return;
        let cancelled = false;

        (async () => {
            const [chapterStats, libraryItem] = await Promise.all([
                DB.getChapterStats(subject.chapters),
                getLocalLibraryItem(subject.subscribeId),
            ]);

            if (cancelled) return;
            setStats(chapterStats);

            const remoteState = libraryItem?.quizState || {};
            const nextConfig = buildConfigFromSources(
                subject.id,
                localStorage.getItem(getSubjectConfigKey(subject.id)),
                remoteState
            );
            setQuizConfig(nextConfig);

            const lastChapId =
                String(remoteState?.lastChapterId || "").trim() ||
                localStorage.getItem(`last_chap_${subject.id}`);

            if (lastChapId) {
                localStorage.setItem(`last_chap_${subject.id}`, lastChapId);
                setTimeout(() => {
                    const el =
                        document.getElementById(`chapter-card-${lastChapId}`) ||
                        document.getElementById(lastChapId);
                    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 100);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [subject]);

    useEffect(() => {
        if (!subject?.id || !subject?.subscribeId) return;

        const toSave = {
            shuffleQ: quizConfig.shuffleQ,
            shuffleO: quizConfig.shuffleO,
            lastFilter: quizConfig.filter,
            filterConfigs: {
                ...quizConfig.filterConfigs,
                [quizConfig.filter]: {
                    startMode: quizConfig.startMode,
                    includeChoice: quizConfig.includeChoice,
                    includeEssay: quizConfig.includeEssay,
                }
            }
        };

        localStorage.setItem(getSubjectConfigKey(subject.id), JSON.stringify(toSave));

        void queueLibraryQuizStateMerge(subject.subscribeId, {
            lastChapterId: localStorage.getItem(`last_chap_${subject.id}`) || "",
            lastFilter: quizConfig.filter,
            shuffleQ: quizConfig.shuffleQ,
            shuffleO: quizConfig.shuffleO,
            filterConfigs: toSave.filterConfigs,
        }).catch(() => false);
    }, [quizConfig, subject?.id, subject?.subscribeId]);

    const handleChapterClick = useCallback((chap) => {
        setKbFocusIndex(null);
        localStorage.setItem(`last_chap_${subject.id}`, chap.id);

        const finalConfig = {
            ...quizConfig,
            filterConfigs: {
                ...quizConfig.filterConfigs,
                [quizConfig.filter]: {
                    startMode: quizConfig.startMode,
                    includeChoice: quizConfig.includeChoice,
                    includeEssay: quizConfig.includeEssay,
                }
            }
        };

        void queueLibraryQuizStateMerge(subject.subscribeId, {
            lastChapterId: chap.id,
            lastFilter: finalConfig.filter,
            shuffleQ: finalConfig.shuffleQ,
            shuffleO: finalConfig.shuffleO,
            filterConfigs: finalConfig.filterConfigs,
        }).catch(() => false);

        onNavigate('quiz', {
            cid: chap.id,
            subject,
            config: finalConfig
        });
    }, [onNavigate, quizConfig, subject]);

    const handleUploadRootEdits = async () => {
        if (!subject || rootSaving) return false;
        setRootSaving(true);
        try {
            const count = await uploadRootEditQueue(subject);
            setPendingRootEdits([]);
            alert(`已上传 ${count} 处修改并替换原 JSON`);
            return true;
        } catch (e) {
            alert("保存失败：" + (e?.message || "未知错误"));
            return false;
        } finally {
            setRootSaving(false);
        }
    };

    const handleDiscardRootEdits = async () => {
        const list = getRootEditQueue(subject);
        for (const item of list) {
            let restored = false;
            for (const chap of subject?.chapters || []) {
                const qs = await DB.getQuestions(chap.id);
                const found = qs.find((q) => q.id === item.questionId);
                if (found) {
                    await DB.updateQuestion({
                        ...found,
                        text: item.originalText || "",
                        answer: item.originalAnswer || "",
                    });
                    restored = true;
                    break;
                }
            }
            if (!restored) {
                // 本地没找到题目时只丢弃待上传记录，避免阻塞返回。
            }
        }
        clearRootEditQueue(subject);
        setPendingRootEdits([]);
    };

    const handleBackFromChapters = useCallback(() => {
        if (rootUser && pendingRootEdits.length > 0) {
            setShowSavePrompt(true);
            return;
        }
        onBack?.();
    }, [onBack, pendingRootEdits.length, rootUser]);

    const handleFilterChange = (nextFilter) => {
        setQuizConfig(prev => ({
            ...prev,
            filter: nextFilter,
            lastFilter: nextFilter,
            ...normalizeFilterConfig(nextFilter, prev.filterConfigs?.[nextFilter]),
        }));
    };

    const handleStartModeChange = (nextStartMode) => {
        setQuizConfig(prev => ({
            ...prev,
            startMode: nextStartMode,
            filterConfigs: {
                ...prev.filterConfigs,
                [prev.filter]: {
                    startMode: nextStartMode,
                    includeChoice: prev.includeChoice,
                    includeEssay: prev.includeEssay,
                }
            }
        }));
    };

    const handleQuestionTypeToggle = (type) => {
        setQuizConfig(prev => {
            const next = {
                includeChoice: prev.includeChoice,
                includeEssay: prev.includeEssay,
            };
            if (type === "choice") next.includeChoice = !next.includeChoice;
            if (type === "essay") next.includeEssay = !next.includeEssay;
            if (!next.includeChoice && !next.includeEssay) return prev;

            return {
                ...prev,
                ...next,
                filterConfigs: {
                    ...prev.filterConfigs,
                    [prev.filter]: {
                        startMode: prev.startMode,
                        includeChoice: next.includeChoice,
                        includeEssay: next.includeEssay,
                    },
                },
            };
        });
    };

    const sortedChapters = useMemo(() => {
        if (!subject) return [];
        const list = [...subject.chapters];
        if (sortDesc) list.reverse();
        return list;
    }, [subject, sortDesc]);

    const rememberedChapterIndex = useMemo(() => {
        if (!subject?.id || !sortedChapters.length) return -1;
        const lastChapterId = localStorage.getItem(`last_chap_${subject.id}`) || "";
        if (!lastChapterId) return -1;
        return sortedChapters.findIndex((chapter) => chapter.id === lastChapterId);
    }, [subject?.id, sortedChapters]);

    useEffect(() => {
        setKbFocusIndex(null);
    }, [sortDesc, subject?.id, showSettings]);

    useEffect(() => {
        if (kbFocusIndex === null) return;
        const target = sortedChapters[kbFocusIndex];
        if (!target) {
            setKbFocusIndex(null);
            return;
        }

        const el = document.getElementById(`chapter-card-${target.id}`);
        if (el) {
            el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
    }, [kbFocusIndex, sortedChapters]);

    useEffect(() => {
        const isTypingTarget = (el) => {
            if (!el) return false;
            const tag = el.tagName?.toLowerCase();
            return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
        };

        const handleKeyDown = (e) => {
            if (isTypingTarget(e.target)) return;

            if (showSettings) {
                if (e.key === "Escape") {
                    e.preventDefault();
                    setShowSettings(false);
                }
                return;
            }

                if (e.key === "Escape") {
                    e.preventDefault();
                    setKbFocusIndex(null);
                handleBackFromChapters();
                return;
            }

            if (!sortedChapters.length) return;

            const move = (dir) => {
                setKbFocusIndex((prev) => {
                    if (prev === null || prev < 0 || prev >= sortedChapters.length) {
                        if (rememberedChapterIndex >= 0) return rememberedChapterIndex;
                        return dir === 1 ? 0 : sortedChapters.length - 1;
                    }
                    return (prev + dir + sortedChapters.length) % sortedChapters.length;
                });
            };

            if (e.key === "ArrowDown") {
                e.preventDefault();
                move(1);
                return;
            }

            if (e.key === "ArrowUp") {
                e.preventDefault();
                move(-1);
                return;
            }

            if (e.key === "Enter" || e.key === " ") {
                if (kbFocusIndex === null) return;
                e.preventDefault();
                const chapter = sortedChapters[kbFocusIndex];
                if (chapter) {
                    handleChapterClick(chapter);
                }
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [showSettings, sortedChapters, kbFocusIndex, rememberedChapterIndex, handleBackFromChapters, handleChapterClick]);

    if (!subject) {
        return <div className="p-4 text-center text-gray-500">请从主页进入 (Subject Missing)</div>;
    }

    return (
        <div className="min-h-screen flex flex-col bg-gray-50">
            <Header
                title={subject.title}
                onBack={handleBackFromChapters}
                centerAction={
                    <div className="grid w-full max-w-[720px] grid-cols-4 gap-1.5">
                        {[
                            { id: "all", label: "全部" },
                            { id: "memorize", label: "背题" },
                            { id: "error", label: "错题" },
                            { id: "star", label: "收藏" }
                        ].map(opt => (
                            <button
                                key={opt.id}
                                onClick={() => handleFilterChange(opt.id)}
                                className={`h-9 rounded-lg px-2 text-xs font-bold transition-colors ${
                                    quizConfig.filter === opt.id
                                        ? "bg-blue-600 text-white shadow-sm"
                                        : "bg-gray-50 text-gray-600 hover:bg-gray-100"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                }
                rightAction={
                    <div className="flex items-center gap-1">
                        <div className="hidden items-center gap-1 sm:flex">
                            {[
                                { id: "choice", label: "选择题", checked: quizConfig.includeChoice },
                                { id: "essay", label: "大题", checked: quizConfig.includeEssay }
                            ].map(opt => (
                                <button
                                    key={opt.id}
                                    onClick={() => handleQuestionTypeToggle(opt.id)}
                                    className={`h-9 rounded-lg border px-2.5 text-sm font-medium transition-colors ${
                                        opt.checked
                                            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                            : "border-gray-200 bg-white text-gray-400 hover:bg-gray-50"
                                    }`}
                                >
                                    {opt.label}
                                </button>
                            ))}
                        </div>

                        {rootUser && pendingRootEdits.length > 0 && (
                            <HeaderActionButton
                                icon={<Save size={16} className="shrink-0" />}
                                onClick={handleUploadRootEdits}
                                className="text-blue-600"
                            >
                                保存{pendingRootEdits.length}
                            </HeaderActionButton>
                        )}

                        <HeaderActionButton
                            icon={<Settings size={16} className="shrink-0" />}
                            onClick={() => setShowSettings(true)}
                        >
                            配置
                        </HeaderActionButton>

                        <HeaderActionButton onClick={() => setSortDesc(v => !v)}>
                            {sortDesc ? "倒序" : "正序"}
                        </HeaderActionButton>
                    </div>
                }
            />

            <main className="flex-1 p-4 max-w-3xl mx-auto w-full">
                <div className="mb-3 rounded-xl border border-gray-200 bg-white p-2 shadow-sm lg:hidden">
                    <div className="grid grid-cols-4 gap-1.5">
                        {[
                            { id: "all", label: "全部" },
                            { id: "memorize", label: "背题" },
                            { id: "error", label: "错题" },
                            { id: "star", label: "收藏" }
                        ].map(opt => (
                            <button
                                key={opt.id}
                                onClick={() => handleFilterChange(opt.id)}
                                className={`min-h-9 rounded-lg px-2 text-xs font-bold transition-colors ${
                                    quizConfig.filter === opt.id
                                        ? "bg-blue-600 text-white"
                                        : "bg-gray-50 text-gray-600 hover:bg-gray-100"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>

                    <div className="mt-2 grid grid-cols-2 gap-1.5 sm:hidden">
                        {[
                            { id: "choice", label: "选择题", checked: quizConfig.includeChoice },
                            { id: "essay", label: "大题", checked: quizConfig.includeEssay }
                        ].map(opt => (
                            <button
                                key={opt.id}
                                onClick={() => handleQuestionTypeToggle(opt.id)}
                                className={`min-h-9 rounded-lg border px-3 text-xs font-bold transition-colors ${
                                    opt.checked
                                        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                        : "border-gray-200 bg-white text-gray-400 hover:bg-gray-50"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="grid gap-2.5">
                    {sortedChapters.map((chap, index) => {
                        const doneCount = stats[chap.id] || 0;
                        const totalCount = chap.count;
                        const percent = totalCount > 0 ? Math.min(100, (doneCount / totalCount) * 100) : 0;

                        return (
<div id={`chapter-card-${chap.id}`} key={chap.id}>
    <div
        onClick={() => handleChapterClick(chap)}
        className={`border border-gray-200 rounded-xl bg-white shadow-sm hover:shadow-md hover:border-blue-300 transition-all cursor-pointer active:scale-[0.99] overflow-hidden ${kbFocusIndex === index ? "ring-2 ring-blue-500 ring-offset-2 border-blue-400" : ""}`}
    >
        <div className="p-3.5">
            <div className="flex justify-between items-start gap-3">
                <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex items-center gap-2">
                        <span className="inline-flex items-center rounded-full border border-blue-100 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 leading-5">
                            {sortDesc
                                ? `Chapter ${subject.chapters.length - index}`
                                : `Chapter ${index + 1}`}
                        </span>
                        <span className="text-[11px] text-gray-400 whitespace-nowrap">
                            {Math.round(percent)}%
                        </span>
                    </div>

                    <div className="font-bold text-gray-800 break-words leading-6">
                        {chap.title}
                    </div>

                    <div className="mt-2">
                        <div className="h-1.5 rounded-full bg-gray-100 overflow-hidden">
                            <div
                                className="h-full rounded-full bg-blue-500 transition-all"
                                style={{ width: `${percent}%` }}
                            />
                        </div>
                        <div className="mt-1.5 text-[11px] text-gray-500">
                            已做 {doneCount} / 共 {totalCount} 题
                        </div>
                    </div>
                </div>

                <Button className="shrink-0 px-3 py-2 text-sm whitespace-nowrap">
                    <PlayCircle size={16} className="mr-1 shrink-0" />
                    开始
                </Button>
            </div>
        </div>
    </div>
</div>
                        );
                    })}
                </div>

                {showSettings && (
                    <div className="fixed left-0 right-0 top-0 bottom-0 z-50 flex items-end justify-center bg-black/45 p-4 sm:items-center">
                        <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
                            <div className="text-lg font-bold text-gray-800 mb-1">刷题配置</div>
                            <div className="text-sm text-gray-500 mb-6">
                                当前配置仅作用于《{subject.title}》，并会记住各模式的上次退出位置。
                            </div>

                            <div className="space-y-6">
                                <div>
                                    <div className="text-xs font-bold text-gray-500 mb-2 uppercase tracking-wider">
                                        题目范围
                                    </div>
                                    <div className="grid grid-cols-4 gap-2">
                                        {[
                                            { id: "all", label: "全部" },
                                            { id: "memorize", label: "背题" },
                                            { id: "error", label: "错题" },
                                            { id: "star", label: "收藏" }
                                        ].map(opt => (
                                            <button
                                                key={opt.id}
                                                onClick={() => handleFilterChange(opt.id)}
                                                className={`py-2 rounded-lg text-xs font-bold border transition-all ${
                                                    quizConfig.filter === opt.id
                                                        ? "bg-blue-600 text-white border-blue-600 shadow-md"
                                                        : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                <div>
                                    <div className="text-xs font-bold text-gray-500 mb-2 uppercase tracking-wider">
                                        起始位置
                                    </div>
                                    <div className="grid grid-cols-3 gap-2">
                                        {[
                                            { id: "first", label: "第一题" },
                                            { id: "todo_first", label: "首个未做" },
                                            { id: "resume", label: "上次退出" }
                                        ].map(opt => (
                                            <button
                                                key={opt.id}
                                                onClick={() => handleStartModeChange(opt.id)}
                                                className={`py-2 rounded-lg text-xs font-bold border transition-all ${
                                                    quizConfig.startMode === opt.id
                                                        ? "bg-blue-600 text-white border-blue-600 shadow-md"
                                                        : "bg-white text-gray-600 border-gray-200 hover:bg-gray-50"
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                    <div className="mt-2 text-xs text-gray-400 leading-5">
                                        默认建议：全部/背题 = 上次退出；错题/收藏 = 第一题。
                                    </div>
                                </div>

                                <div>
                                    <div className="text-xs font-bold text-gray-500 mb-2 uppercase tracking-wider">
                                        题型范围
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                        {[
                                            { id: "choice", label: "选择题", checked: quizConfig.includeChoice },
                                            { id: "essay", label: "大题", checked: quizConfig.includeEssay }
                                        ].map(opt => (
                                            <label
                                                key={opt.id}
                                                className="flex items-center justify-between rounded-xl border border-gray-200 p-3 hover:bg-gray-50 cursor-pointer"
                                            >
                                                <span className="text-sm font-medium text-gray-700">{opt.label}</span>
                                                <input
                                                    type="checkbox"
                                                    checked={opt.checked}
                                                    onChange={() => handleQuestionTypeToggle(opt.id)}
                                                    className="w-5 h-5 accent-blue-600 rounded"
                                                />
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                <div>
                                    <div className="text-xs font-bold text-gray-500 mb-2 uppercase tracking-wider">
                                        顺序设置
                                    </div>
                                    <div className="space-y-3">
                                        <label className="flex items-center justify-between p-3 border border-gray-200 rounded-xl hover:bg-gray-50 cursor-pointer">
                                            <span className="text-sm font-medium text-gray-700">题目乱序</span>
                                            <input
                                                type="checkbox"
                                                checked={quizConfig.shuffleQ}
                                                onChange={e => setQuizConfig(prev => ({ ...prev, shuffleQ: e.target.checked }))}
                                                className="w-5 h-5 accent-blue-600 rounded"
                                            />
                                        </label>

                                        <label className="flex items-center justify-between p-3 border border-gray-200 rounded-xl hover:bg-gray-50 cursor-pointer">
                                            <span className="text-sm font-medium text-gray-700">选项乱序</span>
                                            <input
                                                type="checkbox"
                                                checked={quizConfig.shuffleO}
                                                onChange={e => setQuizConfig(prev => ({ ...prev, shuffleO: e.target.checked }))}
                                                className="w-5 h-5 accent-blue-600 rounded"
                                            />
                                        </label>
                                    </div>
                                </div>
                            </div>

                            <div className="mt-8">
                                <Button className="w-full py-3 shadow-lg" onClick={() => setShowSettings(false)}>
                                    确定
                                </Button>
                            </div>
                        </div>
                    </div>
                )}
            </main>

            {showSavePrompt && (
                <div className="fixed left-0 right-0 top-0 bottom-0 z-50 flex items-end justify-center bg-black/45 p-4 sm:items-center">
                    <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white p-5 shadow-2xl">
                        <div className="flex items-center justify-between gap-3">
                            <div className="text-lg font-bold text-gray-900">保存修改？</div>
                            <button
                                onClick={() => setShowSavePrompt(false)}
                                className="rounded-lg p-2 text-gray-500 hover:bg-gray-100"
                            >
                                <X size={18} />
                            </button>
                        </div>
                        <div className="mt-3 text-sm leading-6 text-gray-600">
                            当前题库有 {pendingRootEdits.length} 处 root 修改尚未上传。保存会替换服务器上的原 JSON；不保存会丢弃这些待上传修改并返回主页。
                        </div>
                        <div className="mt-5 grid grid-cols-3 gap-2">
                            <Button
                                onClick={async () => {
                                    const ok = await handleUploadRootEdits();
                                    if (ok) onBack?.();
                                }}
                                disabled={rootSaving}
                                className="w-full"
                            >
                                保存
                            </Button>
                            <Button
                                variant="outline"
                                onClick={async () => {
                                    await handleDiscardRootEdits();
                                    onBack?.();
                                }}
                                disabled={rootSaving}
                                className="w-full"
                            >
                                不保存
                            </Button>
                            <Button
                                variant="ghost"
                                onClick={() => setShowSavePrompt(false)}
                                disabled={rootSaving}
                                className="w-full"
                            >
                                取消
                            </Button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
