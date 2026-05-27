
// 本地订阅状态（只是 UI：用于把 + 变成 ✅）
const LS_KEY = "subscribed_qbanks";

export function getSubscribedBankIds() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

export function setSubscribedBankIds(set) {
  const arr = Array.from(set || []);
  localStorage.setItem(LS_KEY, JSON.stringify(arr));
}