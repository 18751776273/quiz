import { BACKEND_API_BASE_URL } from "./apiBase";

export async function getQuestionComments(questionId) {
  if (!questionId) return [];

  const res = await fetch(`${BACKEND_API_BASE_URL}/api/comments/${encodeURIComponent(questionId)}`);

  if (!res.ok) {
    throw new Error(`评论加载失败：${res.status}`);
  }

  const json = await res.json();
  if (json?.code && json.code !== 200) {
    throw new Error(json?.message || "评论接口返回异常");
  }

  return Array.isArray(json?.data) ? json.data : [];
}