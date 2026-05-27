import PocketBase from "pocketbase";

// PocketBase 地址
export const PB_URL = "https://api.mol6021023.site/";

// 使用你的 Auth Collection：user_exam
export const AUTH_COLLECTION = "user_exam";

export const pb = new PocketBase(PB_URL);

// 让 authStore 使用 localStorage（PocketBase 默认就是 localStorage；这里显式确保在浏览器环境可用）
pb.autoCancellation(false);

/**
 * 尝试刷新 token（若已登录）
 * - 成功：返回 true
 * - 失败：会清空本地凭据并返回 false
 */
export async function refreshAuthIfNeeded() {
  try {
    if (!pb.authStore.isValid) return false;
    await pb.collection(AUTH_COLLECTION).authRefresh();
    return pb.authStore.isValid;
  } catch {
    pb.authStore.clear();
    return false;
  }
}

export function getCurrentUser() {
  return pb.authStore.model;
}

export function isRootUser(user) {
  // 约定：在 user_exam 里加一个字段 role，root 用户的 role = "root"
  // 你也可以改成：email === "root@xxx.com" 或 username === "root"（按你的实际情况）
  return user?.role === "root";
}
