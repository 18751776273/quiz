import { BACKEND_API_BASE_URL } from "./apiBase";
import { pb } from "./pb";

export async function replaceRootQuestionSource(payload, { timeoutMs = 15000 } = {}) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const path = "/api/library/root/question-source";
  const fallbackBaseUrl =
    BACKEND_API_BASE_URL === "https://quiz.mol6021023.site"
      ? "https://api.mol6021023.site"
      : "";
  const urls = [
    `${BACKEND_API_BASE_URL}${path}`,
    ...(fallbackBaseUrl ? [`${fallbackBaseUrl}${path}`] : []),
  ];

  try {
    let lastError = null;

    for (const url of urls) {
      const res = await fetch(url, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(pb.authStore?.token ? { Authorization: `Bearer ${pb.authStore.token}` } : {}),
        },
        body: JSON.stringify(payload || {}),
        signal: controller?.signal,
      });

      const json = await res.json().catch(() => ({}));
      if (res.ok && (!json?.code || json.code === 200)) {
        return json?.data || json;
      }

      lastError = new Error(json?.message || json?.detail || `源文件替换失败：${res.status}`);
      if (res.status !== 404) break;
    }

    throw lastError || new Error("源文件替换失败");
  } catch (e) {
    if (e?.name === "AbortError") {
      throw new Error("源文件替换请求超时");
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
