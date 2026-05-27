import { useEffect, useMemo, useState } from "react";
import { Header, BookOpen } from "../components/ui";
import {
  fetchStaticBankIndex,
  getStaticBankSubscribeId,
  subscribeStaticBank,
} from "../lib/staticQuestionBank";

import {
  addLibraryItem,
  getLocalLibrarySnapshot,
} from "../lib/librarySync";

import { DB } from "../lib/db";
import { getCurrentUser, isRootUser } from "../lib/pb";
import { getShareUrlForBank } from "../lib/shareLinks";

const PlusBtn = ({ onClick, status = "idle", busy }) => (
  <button
    onClick={onClick}
    disabled={busy || status === "downloaded"}
    className={`w-11 h-9 rounded-lg flex items-center justify-center border transition-all disabled:opacity-60 disabled:cursor-not-allowed ${
      status === "downloaded"
        ? "bg-blue-600 border-blue-600 text-white"
        : status === "subscribed"
        ? "bg-white border-blue-300 text-blue-600 hover:bg-blue-50"
        : "bg-white border-gray-200 text-gray-500 hover:bg-blue-50 hover:border-blue-300"
    }`}
    title={
      status === "downloaded"
        ? "已订阅并已下载"
        : status === "subscribed"
        ? "已订阅，点击下载到本机"
        : "订阅并下载到本机"
    }
  >
    {busy ? (
      <span className="text-xs">…</span>
    ) : status === "downloaded" ? (
      <span className="text-xs font-bold">已订</span>
    ) : status === "subscribed" ? (
      <span className="text-xs font-bold">下载</span>
    ) : (
      <span className="text-lg font-black">+</span>
    )}
  </button>
);

const ShareBtn = ({ onClick, copied }) => (
  <button
    onClick={onClick}
    className={`h-9 rounded-lg border px-3 text-sm font-bold transition-colors ${
      copied
        ? "border-green-200 bg-green-50 text-green-700"
        : "border-blue-300 bg-white text-blue-600 hover:bg-blue-50"
    }`}
    title="复制分享链接"
  >
    {copied ? "已复制" : "分享"}
  </button>
);

// 平台名称映射表（把英文文件夹名转为好看的中文标签）
const platformNameMap = {
  "yikaobang": "医考帮",
  "zhuoyue": "卓越",
  "jiguang": "极光",
  "fojiao": "佛脚",
  "522": "522",
  "人卫学习指导": "人卫学习指导",
};

export const SubscribeView = ({ onBack, onNavigate }) => {
  const user = getCurrentUser();
  const root = isRootUser(user);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [staticIndex, setStaticIndex] = useState({
    version: 1,
    generatedAt: "",
    banks: [],
    yikaobang: [],
  });

  const [busyId, setBusyId] = useState(null);
  const [copiedId, setCopiedId] = useState("");
  const [subscribed, setSubscribed] = useState(new Set());
  const [downloaded, setDownloaded] = useState(new Set());
  
  // 新增：当前选中的平台标签
  const [selectedPlatform, setSelectedPlatform] = useState("全部");

  const reload = async () => {
    try {
      setLoading(true);

      const [indexData, librarySnapshot, localSubjects] = await Promise.all([
        fetchStaticBankIndex(),
        getLocalLibrarySnapshot(),
        DB.getSubjects(),
      ]);

      setStaticIndex(indexData);
      setSubscribed(new Set(librarySnapshot.map((item) => item.subscribeId)));

      const localDownloaded = new Set(
        (localSubjects || [])
          .map((sub) => String(sub?.subscribeId || "").trim())
          .filter(Boolean)
      );
      setDownloaded(localDownloaded);

      setErr("");
    } catch (e) {
      setErr(e?.message || "题库列表加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    reload();
  }, []);

  // 新增：从数据中动态提取所有存在的平台 (mode)
  const platforms = useMemo(() => {
    const pSet = new Set();
    (staticIndex?.banks || []).forEach(it => {
      if (it.mode) pSet.add(it.mode);
    });
    // 保证 "全部" 永远在第一位
    return ["全部", ...Array.from(pSet)];
  }, [staticIndex]);

  // 修改：在原有搜索过滤的基础上，增加平台过滤
  const items = useMemo(() => {
    const base = (staticIndex?.banks || []).map((it) => ({
      ...it,
      key: `static:${it.dir || it.id || it.name}`,
      subscribeId: getStaticBankSubscribeId(it),
      name: it.name || it.dir || it.id || "未命名题库",
      modeLabel: it.mode || "未知引擎",
    }));

    const kw = q.trim().toLowerCase();

    return base.filter((it) => {
      // 1. 匹配搜索关键字
      const matchSearch = !kw || String(it.name || "").toLowerCase().includes(kw);
      // 2. 匹配平台标签
      const matchPlatform = selectedPlatform === "全部" || it.mode === selectedPlatform;
      
      return matchSearch && matchPlatform;
    });
  }, [staticIndex, q, selectedPlatform]);


  const handleSubscribe = async (bank) => {
    if (busyId) return;

    const subscribeId = getStaticBankSubscribeId(bank);
    setBusyId(subscribeId);

    try {
      await addLibraryItem({
        subscribeId,
        bankName: bank?.name || bank?.dir || "未命名题库",
        sourceKey: String(bank?.mode || "unknown").toLowerCase(),
        sourceLabel: getDisplayName(bank?.mode || "未知来源"),
      });

      try {
        await subscribeStaticBank(bank);
      } catch (e) {
        alert(`已加入订阅，但本机下载失败：${e?.message || "未知错误"}`);
      }

      await reload();
      onNavigate?.("home");
    } catch (e) {
      alert("订阅失败：" + (e?.message || "未知错误"));
    } finally {
      setBusyId(null);
    }
  };

  const handleShare = async (bank) => {
    const subscribeId = getStaticBankSubscribeId(bank);
    const url = getShareUrlForBank(bank);

    try {
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(url);
        } catch {
          const input = document.createElement("textarea");
          input.value = url;
          input.setAttribute("readonly", "");
          input.style.position = "fixed";
          input.style.opacity = "0";
          document.body.appendChild(input);
          input.select();
          document.execCommand("copy");
          document.body.removeChild(input);
        }
      } else {
        const input = document.createElement("textarea");
        input.value = url;
        input.setAttribute("readonly", "");
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        document.body.removeChild(input);
      }

      setCopiedId(subscribeId);
      window.setTimeout(() => {
        setCopiedId((current) => (current === subscribeId ? "" : current));
      }, 1500);
    } catch {
      alert(`复制失败，请手动复制：${url}`);
    }
  };

  // 获取显示的标签名称
  const getDisplayName = (val) => {
    if (val === "全部") return "全部";
    // 如果字典里有映射就用映射，没有就直接显示原名（比如大写的拼音）
    return platformNameMap[val.toLowerCase()] || val;
  };

  return (
    <div className="min-h-screen flex flex-col bg-gray-50 overflow-x-hidden">
      <Header title="订阅题库" onBack={onBack} />

      <main className="flex-1 w-full max-w-3xl mx-auto px-4 py-4 space-y-4 overflow-x-hidden">
        
        {/* 顶部控制区 */}
        <div className="w-full min-w-0 max-w-full bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          {/* 搜索框 */}
          <div className="p-3 border-b border-gray-100">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索题库名称…"
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-gray-50 outline-none focus:bg-white focus:border-blue-300 text-sm"
            />
          </div>

          {/* 浏览器样式的标签页 (Tabs) */}
          {platforms.length > 1 && (
            <div className="flex max-w-full overflow-x-auto bg-gray-50 scrollbar-hide">
              {platforms.map((plat) => (
                <button
                  key={plat}
                  onClick={() => setSelectedPlatform(plat)}
                  className={`shrink-0 px-5 py-3 text-sm font-bold border-b-2 transition-all outline-none ${
                    selectedPlatform === plat
                      ? "border-blue-600 text-blue-600 bg-white" // 选中的类似浏览器当前激活的 Tab
                      : "border-transparent text-gray-500 hover:text-gray-800 hover:bg-gray-100/50"
                  }`}
                >
                  {getDisplayName(plat)}
                </button>
              ))}
            </div>
          )}
        </div>

        {loading ? (
          <div className="text-center py-10 text-gray-400">正在加载题库列表…</div>
        ) : err ? (
          <div className="text-center py-10 text-red-500">{err}</div>
        ) : items.length === 0 ? (
          <div className="text-center py-10 text-gray-400 border-2 border-dashed border-gray-200 rounded-xl">
            没有匹配的题库
          </div>
        ) : (
          <div className="grid gap-3 w-full min-w-0">
            {items.map((it) => {
              const done = subscribed.has(it.subscribeId);
              const isDownloaded = downloaded.has(it.subscribeId);
              const busy = busyId === it.subscribeId;

              return (
                <div
                  key={it.key}
                  className={`w-full min-w-0 max-w-full bg-white p-4 rounded-xl border shadow-sm transition-all flex items-center justify-between gap-3 overflow-hidden ${
                    done
                      ? "border-blue-300 bg-blue-50/30"
                      : "border-gray-200 hover:border-blue-300 hover:shadow-md"
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
                    <div
                      className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
                        done
                          ? "bg-blue-200 text-blue-800"
                          : "bg-blue-100 text-blue-600"
                      }`}
                    >
                      <BookOpen size={20} />
                    </div>

                    <div className="min-w-0 flex-1 overflow-hidden">
                      <div className="font-bold text-gray-800 truncate">{it.name}</div>
                      <div className="text-xs text-gray-500 mt-1 flex flex-wrap items-center gap-2">
                        {/* 可以展示当前所属平台 */}
                        <span className="bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded text-[10px]">
                          {getDisplayName(it.modeLabel)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {root && (
                      <ShareBtn
                        copied={copiedId === it.subscribeId}
                        onClick={() => handleShare(it)}
                      />
                    )}
                    {root ? (
                      <PlusBtn
                        status={done ? (isDownloaded ? "downloaded" : "subscribed") : "idle"}
                        busy={busy}
                        onClick={() => handleSubscribe(it)}
                      />
                    ) : (
                      <PlusBtn
                        status={done ? (isDownloaded ? "downloaded" : "subscribed") : "idle"}
                        busy={busy}
                        onClick={() => handleSubscribe(it)}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
};
