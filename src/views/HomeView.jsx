import { useState, useCallback, useEffect, useMemo } from "react";
import { Header, HeaderActionButton, Card, Button, APP_VERSION, UPDATE_LOGS, Upload, ChevronRight, FileText, Settings, X } from "../components/ui";
import { DB } from "../lib/db";
import {
  getLocalLibrarySnapshot,
} from "../lib/librarySync";
import {
  fetchStaticBankIndex,
  getStaticBankSubscribeId,
  subscribeStaticBank,
} from "../lib/staticQuestionBank";
import { getCurrentUser } from "../lib/pb";

let HOME_VIEW_CACHE = {
  userId: "",
  subjects: [],
  subjectStats: {},
};
let HOME_BANK_INDEX_CACHE = null;

export const HomeView = ({ onNavigate }) => {
    const user = getCurrentUser();
    const userId = user?.id || "";

    const cachedForCurrentUser = HOME_VIEW_CACHE?.userId === userId ? HOME_VIEW_CACHE : null;

    const [subjects, setSubjects] = useState(() => cachedForCurrentUser?.subjects || []);
    const [loading, setLoading] = useState(() => !cachedForCurrentUser);
    const [showLog, setShowLog] = useState(false);
    const [subjectStats, setSubjectStats] = useState(() => cachedForCurrentUser?.subjectStats || {});
    const [selectedPlatform, setSelectedPlatform] = useState("全部");
    const [kbFocusIndex, setKbFocusIndex] = useState(null);

    const platformNameMap = useMemo(() => ({
        yikaobang: "医考帮",
        zhuoyue: "卓越",
        jiguang: "极光",
        fojiao: "佛脚",
        "522": "522",
        "人卫学习指导": "人卫学习指导",
        unknown: "未知来源",
    }), []);

    const getDisplayName = (sub) => {
        if (typeof sub === "string") {
            if (sub === "全部") return "全部";
            return platformNameMap[sub] || sub;
        }

        return (
            sub?.sourceLabel ||
            platformNameMap[sub?.sourceKey] ||
            sub?.source ||
            "未知来源"
        );
    };

    const needsRwsgRedownload = (sub) => {
        const local = sub?.localSubject;
        if (!local) return false;
        if (String(local.sourceKey || sub?.sourceKey || "") !== "人卫学习指导") return false;

        const ids = [
            local.id,
            ...(Array.isArray(local.chapters) ? local.chapters.map((chap) => chap?.id) : []),
        ].filter(Boolean);

        return ids.some((id) => String(id).startsWith("nm522"));
    };

    const loadData = useCallback(async ({ silent = false } = {}) => {
        if (!silent) setLoading(true);

        try {
            const [librarySnapshot, localSubjects] = await Promise.all([
                getLocalLibrarySnapshot(),
                DB.getSubjects(),
            ]);

            const localMap = new Map(
                (localSubjects || [])
                    .filter((sub) => sub?.subscribeId)
                    .map((sub) => [sub.subscribeId, sub])
            );

            const merged = (librarySnapshot || []).map((item) => {
                const local = localMap.get(item.subscribeId);

                return {
                    subscribeId: item.subscribeId,
                    title: local?.title || item.bankName || "已订阅题库",
                    sourceKey: local?.sourceKey || item.sourceKey || "unknown",
                    sourceLabel: local?.sourceLabel || item.sourceLabel || "未知来源",
                    chapters: local?.chapters || [],
                    totalQuestions: local?.totalQuestions || item.totalQuestions || 0,
                    remoteChapterCount: Number(item?.chapterCount || 0),
                    remoteDoneCount: Number(item?.doneCount || 0),
                    remoteTotalQuestions: Number(item?.totalQuestions || 0),
                    summaryClientTimestamp: Number(item?.summaryClientTimestamp || 0),
                    localSubject: local || null,
                    bank: null,
                    isDownloaded: !!local,
                };
            });

            const statsEntries = await Promise.all(
                merged
                    .filter((sub) => sub.isDownloaded && sub.localSubject)
                    .map(async (sub) => {
                        const chapterStats = await DB.getChapterStats(sub.localSubject.chapters || []);
                        const done = Object.values(chapterStats || {}).reduce(
                            (sum, n) => sum + (Number(n) || 0),
                            0
                        );
                        const total =
                            sub.localSubject.totalQuestions ||
                            (sub.localSubject.chapters || []).reduce((sum, chap) => sum + (chap.count || 0), 0);

                        return [
                            sub.subscribeId,
                            {
                                done,
                                total,
                                percent: total > 0 ? Math.min(100, (done / total) * 100) : 0,
                                statSource: "local",
                            }
                        ];
                    })
            );

            const remoteStatsEntries = merged
                .filter((sub) => !sub.isDownloaded)
                .map((sub) => {
                    const total = Number(sub.remoteTotalQuestions || 0);
                    const done = Number(sub.remoteDoneCount || 0);
                    const hasCloudSummary = total > 0 || done > 0 || Number(sub.summaryClientTimestamp || 0) > 0;

                    return [
                        sub.subscribeId,
                        {
                            done,
                            total,
                            percent: total > 0 ? Math.min(100, (done / total) * 100) : 0,
                            statSource: hasCloudSummary ? "cloud" : "none",
                        }
                    ];
                });

            const nextSubjectStats = Object.fromEntries([
                ...remoteStatsEntries,
                ...statsEntries,
            ]);

            HOME_VIEW_CACHE = {
                userId,
                subjects: merged,
                subjectStats: nextSubjectStats,
            };

            setSubjects(merged);
            setSubjectStats(nextSubjectStats);
        } finally {
            if (!silent) setLoading(false);
        }
    }, [userId]);

    useEffect(() => {
        loadData({ silent: !!cachedForCurrentUser });
    }, [cachedForCurrentUser, loadData]);

    const handleOpenSubject = useCallback(async (sub) => {
        setKbFocusIndex(null);

        if (sub.isDownloaded && sub.localSubject && !needsRwsgRedownload(sub)) {
            onNavigate("chapters", { subject: sub.localSubject });
            return;
        }

        try {
            setLoading(true);

            if (!HOME_BANK_INDEX_CACHE) {
                HOME_BANK_INDEX_CACHE = await fetchStaticBankIndex();
            }

            const bank =
                sub.bank ||
                (HOME_BANK_INDEX_CACHE?.banks || []).find(
                    (item) => getStaticBankSubscribeId(item) === sub.subscribeId
                );

            if (!bank) {
                alert("该题库当前无法下载：未在服务器索引中找到对应资源。");
                return;
            }

            await subscribeStaticBank(bank);

            const latestSubjects = await DB.getSubjects();
            const downloaded = latestSubjects.find(
                (item) => String(item?.subscribeId || "") === sub.subscribeId
            );

            await loadData();

            if (downloaded) {
                onNavigate("chapters", { subject: downloaded });
            } else {
                alert("题库下载完成，但未找到本地科目数据。");
            }
        } catch (e) {
            alert("下载失败：" + (e?.message || "未知错误"));
        } finally {
            setLoading(false);
        }
    }, [loadData, onNavigate]);

    const normalizedSubjects = useMemo(() => {
        return (subjects || []).map((sub) => ({
            ...sub,
            sourceKey: sub?.sourceKey || "unknown",
            sourceLabel:
                sub?.sourceLabel ||
                platformNameMap[sub?.sourceKey] ||
                sub?.source ||
                "未知来源",
        }));
    }, [platformNameMap, subjects]);

    const platforms = useMemo(() => {
        const set = new Set();
        normalizedSubjects.forEach((sub) => {
            if (sub.sourceKey) set.add(sub.sourceKey);
        });
        return ["全部", ...Array.from(set)];
    }, [normalizedSubjects]);

    const visibleSubjects = useMemo(() => {
        if (selectedPlatform === "全部") return normalizedSubjects;
        return normalizedSubjects.filter((sub) => sub.sourceKey === selectedPlatform);
    }, [normalizedSubjects, selectedPlatform]);

    useEffect(() => {
        setKbFocusIndex(null);
    }, [selectedPlatform, loading]);

    useEffect(() => {
        if (kbFocusIndex === null) return;
        const target = visibleSubjects[kbFocusIndex];
        if (!target) {
            setKbFocusIndex(null);
            return;
        }

        const el = document.getElementById(`home-subject-${target.subscribeId}`);
        if (el) {
            el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
    }, [kbFocusIndex, visibleSubjects]);

    useEffect(() => {
        const isTypingTarget = (el) => {
            if (!el) return false;
            const tag = el.tagName?.toLowerCase();
            return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
        };

        const handleKeyDown = (e) => {
            if (isTypingTarget(e.target)) return;

            if (showLog) {
                if (e.key === "Escape") {
                    e.preventDefault();
                    setShowLog(false);
                }
                return;
            }

            if (!visibleSubjects.length) return;

            const move = (dir) => {
                setKbFocusIndex((prev) => {
                    if (prev === null || prev < 0 || prev >= visibleSubjects.length) {
                        return dir === 1 ? 0 : visibleSubjects.length - 1;
                    }
                    return (prev + dir + visibleSubjects.length) % visibleSubjects.length;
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
                const subject = visibleSubjects[kbFocusIndex];
                if (subject) {
                    handleOpenSubject(subject);
                }
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [handleOpenSubject, showLog, visibleSubjects, kbFocusIndex]);

    return (
        <div className="min-h-screen flex flex-col bg-gray-50">
            <Header
                title="主页"
                rightAction={
                    <div className="flex min-w-max items-center justify-end gap-1 whitespace-nowrap">
                        <HeaderActionButton
                            icon={<Upload size={16} className="shrink-0" />}
                            onClick={() => onNavigate("subscribe")}
                        >
                            订阅题库
                        </HeaderActionButton>

                        <HeaderActionButton
                            icon={<Settings size={16} className="shrink-0" />}
                            onClick={() => onNavigate("manage")}
                        >
                            管理题库
                        </HeaderActionButton>

                        <HeaderActionButton onClick={() => onNavigate(user ? "account" : "auth")}>
                            {user ? "账户" : "登录"}
                        </HeaderActionButton>
                    </div>
                }
            />

            <main className="flex-1 w-full max-w-5xl mx-auto px-4 py-4 overflow-x-hidden">
                <div className="mb-4 max-w-full rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-600 to-blue-500 p-4 text-white shadow-sm overflow-hidden">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0 flex-1">
                            <div className="font-bold text-lg">
                                南医刷题 {APP_VERSION}
                            </div>
                            <a
                                href="https://update.mol6021023.site/quiz/app-release.apk"
                                target="_blank"
                                rel="noreferrer"
                                className="mt-1 block text-sm text-blue-50 break-all underline underline-offset-2"
                            >
                                安卓app下载：https://update.mol6021023.site/quiz/app-release.apk
                            </a>
                        </div>

                        <button
                            onClick={() => setShowLog(true)}
                            className="shrink-0 inline-flex items-center rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-sm font-medium text-white hover:bg-white/15 transition-colors"
                        >
                            <FileText size={18} className="mr-1 shrink-0" />
                            查看公告
                        </button>
                    </div>
                </div>

                {loading ? (
                    <div className="text-center text-gray-400 py-12">加载中...</div>
                ) : normalizedSubjects.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-8 text-center">
                        <div className="text-gray-500 mb-3">还没有题库</div>
                        <Button onClick={() => onNavigate("subscribe")}>
                            <Upload size={18} className="mr-1" />
                            去订阅题库
                        </Button>
                    </div>
                ) : (
                    <>
                        {platforms.length > 1 && (
                            <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden mb-4">
                                <div className="flex overflow-x-auto bg-gray-50 scrollbar-hide">
                                    {platforms.map((plat) => (
                                        <button
                                            key={plat}
                                            onClick={() => setSelectedPlatform(plat)}
                                            className={`shrink-0 px-5 py-3 text-sm font-bold border-b-2 transition-all outline-none ${
                                                selectedPlatform === plat
                                                    ? "border-blue-600 text-blue-600 bg-white"
                                                    : "border-transparent text-gray-500 hover:text-gray-800 hover:bg-gray-100/50"
                                            }`}
                                        >
                                            {getDisplayName(plat)}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className="grid gap-3 w-full min-w-0">
                            {visibleSubjects.map((sub, index) => {
                                const stat = subjectStats[sub.subscribeId] || {
                                    done: 0,
                                    total: sub.totalQuestions || 0,
                                    percent: 0,
                                    statSource: "none",
                                };
                                const chapterCount = sub.isDownloaded
                                    ? (sub.chapters?.length || 0)
                                    : Number(sub.remoteChapterCount || 0);

                                return (
                                    <div id={`home-subject-${sub.subscribeId}`} key={sub.subscribeId}>
                                        <Card
                                            onClick={() => handleOpenSubject(sub)}
                                            className={`w-full min-w-0 p-4 overflow-hidden ${kbFocusIndex === index ? "ring-2 ring-blue-500 ring-offset-2 border-blue-400" : ""}`}
                                        >
                                            <div className="flex items-start justify-between gap-3 min-w-0">
                                                <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <div className="font-bold text-gray-800 break-words min-w-0">
                                                        {sub.title}
                                                    </div>

                                                    <span className="bg-gray-100 text-gray-600 px-2 py-0.5 rounded text-[11px]">
                                                        {getDisplayName(sub)}
                                                    </span>

                                                    {!sub.isDownloaded && (
                                                        <span className="bg-amber-50 text-amber-700 px-2 py-0.5 rounded text-[11px]">
                                                            未下载到本机
                                                        </span>
                                                    )}

                                                    {!sub.isDownloaded && stat.statSource === "cloud" && (
                                                        <span className="bg-blue-50 text-blue-700 px-2 py-0.5 rounded text-[11px]">
                                                            云端进度
                                                        </span>
                                                    )}
                                                </div>

                                                <div className="text-sm text-gray-500 mt-1">
                                                    {chapterCount || 0} 个章节 · {stat.total || 0} 题
                                                </div>

                                                <div className="mt-3">
                                                    <div className="flex items-center justify-between text-xs text-gray-500 mb-1">
                                                        <span>已做 {stat.done} / {stat.total}</span>
                                                        <span>{Math.round(stat.percent)}%</span>
                                                    </div>

                                                    <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
                                                        <div
                                                            className="h-full rounded-full bg-blue-500 transition-all"
                                                            style={{ width: `${stat.percent}%` }}
                                                        />
                                                    </div>
                                                </div>
                                            </div>

                                            <ChevronRight size={20} className="text-gray-300 shrink-0 self-center" />
                                            </div>
                                        </Card>
                                    </div>
                                );
                            })}
                        </div>
                    </>
                )}
            </main>

            {showLog && (
                <div className="fixed left-0 right-0 top-0 bottom-0 z-50 flex items-end justify-center bg-black/45 p-4 sm:items-center">
                    <div className="w-full max-w-lg overflow-hidden rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
                        <div className="flex items-center justify-between mb-4">
                            <div className="text-lg font-bold text-gray-800">公告 / 更新日志</div>
                            <button
                                onClick={() => setShowLog(false)}
                                className="p-2 rounded-lg hover:bg-gray-100 text-gray-500"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="space-y-3 max-h-[60vh] overflow-auto">
                            {UPDATE_LOGS.map((item, idx) => (
                                <div key={idx} className="border border-gray-200 rounded-xl p-4">
                                    <div className="font-bold text-gray-800">{item.version}</div>
                                    <div className="text-sm text-gray-600 mt-1">{item.content}</div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
