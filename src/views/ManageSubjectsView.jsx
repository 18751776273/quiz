import { useCallback, useEffect, useState } from "react";
import { Header, Card, Button, Trash2 } from "../components/ui";
import { DB } from "../lib/db";
import {
  getLocalLibrarySnapshot,
  removeLibraryItem,
  reorderLibraryItem,
} from "../lib/librarySync";

export const ManageSubjectsView = ({ onBack }) => {
    const [subjects, setSubjects] = useState([]);
    const [loading, setLoading] = useState(true);

    const loadData = useCallback(async () => {
        setLoading(true);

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
            sourceLabel: local?.sourceLabel || item.sourceLabel || "未知来源",
            chapters: local?.chapters || [],
            totalQuestions: local?.totalQuestions || 0,
            isDownloaded: !!local,
            localSubject: local || null,
            };
        });

        setSubjects(merged);
        setLoading(false);
    }, []);

    useEffect(() => {
        void Promise.resolve().then(loadData);
    }, [loadData]);

    const moveSubject = async (index, direction) => {
        const next = await reorderLibraryItem(index, direction);
        if (!next) return;
        await loadData();
    };

    const handleDelete = async (sub) => {
        const ok = confirm(`确定删除《${sub.title}》吗？\n会同步取消订阅，并删除本机缓存题库内容；做题记录会保留。`);
        if (!ok) return;

        await removeLibraryItem(sub.subscribeId);

        if (sub.localSubject) {
            await DB.deleteSubjectKeepRecords(sub.localSubject);
        }

        await loadData();
    };

    return (
        <div className="min-h-screen flex flex-col bg-gray-50">
            <Header
                title="管理题库"
                onBack={onBack}
            />

            <main className="flex-1 p-4 max-w-4xl mx-auto w-full">
                {loading ? (
                    <div className="text-center text-gray-400 py-12">加载中...</div>
                ) : subjects.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-8 text-center text-gray-500">
                        暂无题库
                    </div>
                ) : (
                    <div className="space-y-3">
                        {subjects.map((sub, index) => (
                            <Card key={sub.subscribeId} className="p-4">
                                <div className="flex items-center justify-between gap-4">
                                    <div className="min-w-0">
                                        <div className="font-bold text-gray-800 break-words">
                                            {sub.title}
                                        </div>
                                        <div className="text-sm text-gray-500 mt-1">
                                            {sub.chapters?.length || 0} 个章节 · {sub.totalQuestions || 0} 题
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2 shrink-0">
                                        <Button
                                            variant="ghost"
                                            className="px-3"
                                            onClick={() => moveSubject(index, -1)}
                                            disabled={index === 0}
                                        >
                                            上移
                                        </Button>
                                        <Button
                                            variant="ghost"
                                            className="px-3"
                                            onClick={() => moveSubject(index, 1)}
                                            disabled={index === subjects.length - 1}
                                        >
                                            下移
                                        </Button>
                                        <Button
                                            variant="danger"
                                            className="px-3"
                                            onClick={() => handleDelete(sub)}
                                        >
                                            <Trash2 size={16} className="mr-1" />
                                            删除
                                        </Button>
                                    </div>
                                </div>
                            </Card>
                        ))}
                    </div>
                )}
            </main>
        </div>
    );
};
