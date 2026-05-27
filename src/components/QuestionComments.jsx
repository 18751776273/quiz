import { useEffect, useMemo, useState } from "react";
import { getQuestionComments } from "../lib/comments";

const COMMENT_EXPANDED_KEY_PREFIX = "comment_expanded_";
const COMMENT_CACHE_KEY_PREFIX = "comment_cache_";

const getCommentExpandedKey = (questionId) =>
  `${COMMENT_EXPANDED_KEY_PREFIX}${String(questionId || "")}`;

const getCommentCacheKey = (questionId) =>
  `${COMMENT_CACHE_KEY_PREFIX}${String(questionId || "")}`;

const readCommentExpanded = (questionId) => {
  if (!questionId) return false;

  try {
    return localStorage.getItem(getCommentExpandedKey(questionId)) === "true";
  } catch {
    return false;
  }
};

const writeCommentExpanded = (questionId, expanded) => {
  if (!questionId) return;

  try {
    localStorage.setItem(getCommentExpandedKey(questionId), String(expanded));
  } catch {
    // Browsers can block localStorage in private or restricted contexts.
  }
};

const readCommentCache = (questionId) => {
  if (!questionId) return { hit: false, data: [] };

  try {
    const raw = localStorage.getItem(getCommentCacheKey(questionId));
    if (raw === null) return { hit: false, data: [] };

    const parsed = JSON.parse(raw);
    return { hit: true, data: Array.isArray(parsed) ? parsed : [] };
  } catch {
    return { hit: false, data: [] };
  }
};

const writeCommentCache = (questionId, comments) => {
  if (!questionId) return;

  try {
    localStorage.setItem(
      getCommentCacheKey(questionId),
      JSON.stringify(Array.isArray(comments) ? comments : [])
    );
  } catch {
    // Ignore quota or privacy-mode storage failures.
  }
};

const formatCommentTime = (value) => {
  if (!value) return "";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  const diff = Date.now() - date.getTime();
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;

  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;
};

const buildCommentTree = (list) => {
  const normalized = (list || []).map((item) => ({
    ...item,
    id: String(item.id),
    parent_id: String(item.parent_id ?? "0"),
    user_id: String(item.user_id ?? ""),
    to_user_id: String(item.to_user_id ?? ""),
    praise_num: Number(item.praise_num || 0),
    is_essence: Number(item.is_essence || 0),
    children: [],
  }));

  const userMap = {};
  normalized.forEach((item) => {
    if (item.user_id && item.nickname) {
      userMap[item.user_id] = item.nickname;
    }
  });

  const nodeMap = new Map(normalized.map((item) => [item.id, item]));
  const roots = [];

  normalized.forEach((item) => {
    if (item.parent_id !== "0" && nodeMap.has(item.parent_id)) {
      nodeMap.get(item.parent_id).children.push(item);
    } else {
      roots.push(item);
    }
  });

  const rootSorter = (a, b) => {
    if (b.is_essence !== a.is_essence) return b.is_essence - a.is_essence;
    if (b.praise_num !== a.praise_num) return b.praise_num - a.praise_num;
    return new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
  };

  const replySorter = (a, b) =>
    new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();

  const sortReplies = (nodes) => {
    nodes.sort(replySorter);
    nodes.forEach((node) => {
      if (Array.isArray(node.children) && node.children.length) {
        sortReplies(node.children);
      }
    });
  };

  roots.sort(rootSorter);
  roots.forEach((node) => {
    if (Array.isArray(node.children) && node.children.length) {
      sortReplies(node.children);
    }
  });

  return { roots, userMap };
};

const CommentItem = ({ item, userMap, depth = 0 }) => {
  const replyTarget =
    item.to_user_id && userMap[item.to_user_id] ? userMap[item.to_user_id] : "";

  return (
    <div className={depth > 0 ? "ml-4 pl-4 border-l border-gray-100" : ""}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-gray-800">
              {item.nickname || "匿名用户"}
            </span>

            {item.is_essence === 1 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-700 border border-amber-200">
                精选
              </span>
            )}

            <span className="text-[11px] text-gray-400">
              {formatCommentTime(item.created_at)}
            </span>
          </div>

          <div className="mt-2 text-sm text-gray-700 leading-6 break-words whitespace-pre-wrap">
            {replyTarget ? (
              <>
                <span className="text-blue-600 font-medium">回复 @{replyTarget}</span>{" "}
                {item.content}
              </>
            ) : (
              item.content
            )}
          </div>
        </div>

        <div className="shrink-0 text-xs text-gray-400 bg-gray-50 border border-gray-200 rounded-full px-2 py-1">
          👍 {item.praise_num}
        </div>
      </div>

      {Array.isArray(item.children) && item.children.length > 0 && (
        <div className="mt-3 space-y-3">
          {item.children.map((child) => (
            <CommentItem
              key={child.id}
              item={child}
              userMap={userMap}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const QuestionComments = ({ questionId }) => {
  const [expanded, setExpanded] = useState(() => readCommentExpanded(questionId));
  const [loadedQuestionId, setLoadedQuestionId] = useState(() => {
    const cache = readCommentCache(questionId);
    return cache.hit ? questionId : null;
  });
  const [comments, setComments] = useState(() => readCommentCache(questionId).data);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const cache = readCommentCache(questionId);

    setExpanded(readCommentExpanded(questionId));
    setLoadedQuestionId(cache.hit ? questionId : null);
    setComments(cache.data);
    setLoading(false);
    setErr("");
  }, [questionId]);

  useEffect(() => {
    if (!expanded) return;
    if (!questionId) return;
    if (loadedQuestionId === questionId) return;

    let cancelled = false;

    const loadComments = async () => {
      try {
        setLoading(true);
        setErr("");
        const list = await getQuestionComments(questionId);
        if (cancelled) return;
        writeCommentCache(questionId, list);
        setComments(list);
        setLoadedQuestionId(questionId);
      } catch (e) {
        if (cancelled) return;
        setErr(e?.message || "评论加载失败");
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    loadComments();

    return () => {
      cancelled = true;
    };
  }, [expanded, questionId, loadedQuestionId]);

  const { roots, userMap } = useMemo(() => buildCommentTree(comments), [comments]);

  const handleToggle = () => {
    const nextExpanded = !expanded;
    setExpanded(nextExpanded);
    writeCommentExpanded(questionId, nextExpanded);
  };

  const totalCount =
    loadedQuestionId === questionId ? comments.length : null;

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
      <button
        onClick={handleToggle}
        className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-gray-50 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-bold text-gray-800">评论区</span>
          {totalCount !== null && (
            <span className="text-xs text-gray-400">共 {totalCount} 条</span>
          )}
        </div>

        <span className="text-sm text-blue-600 font-medium">
          {expanded ? "收起" : "展开"}
        </span>
      </button>

      {expanded && (
        <div className="border-t border-gray-100 px-4 py-4 bg-gray-50/60">
          {loading ? (
            <div className="text-sm text-gray-400">正在加载评论...</div>
          ) : err ? (
            <div className="text-sm text-red-500">{err}</div>
          ) : roots.length === 0 ? (
            <div className="text-sm text-gray-400">暂无评论</div>
          ) : (
            <div className="space-y-4">
              {roots.map((item) => (
                <div
                  key={item.id}
                  className="bg-white rounded-xl border border-gray-200 p-4 shadow-sm"
                >
                  <CommentItem item={item} userMap={userMap} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
