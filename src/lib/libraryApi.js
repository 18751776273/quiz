import { BACKEND_API_BASE_URL } from "./apiBase";
import { pb } from "./pb";

const buildHeaders = (useJson = true) => {
  const headers = {};

  if (useJson) {
    headers["Content-Type"] = "application/json";
  }

  if (pb.authStore?.token) {
    headers["Authorization"] = `Bearer ${pb.authStore.token}`;
  }

  return headers;
};

const requestJson = async (
  url,
  { method = "GET", body, timeoutMs = 5000, keepalive = false } = {}
) => {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetch(url, {
      method,
      headers: buildHeaders(body !== undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      keepalive,
      signal: controller?.signal,
    });

    if (!res.ok) {
      throw new Error(`题库同步接口异常：${res.status}`);
    }

    const json = await res.json();

    if (json?.code && json.code !== 200) {
      throw new Error(json?.message || "题库同步接口返回异常");
    }

    return json?.data ?? json;
  } catch (e) {
    if (e?.name === "AbortError") {
      throw new Error("题库同步请求超时");
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export async function fetchLibrarySnapshot({ timeoutMs = 5000 } = {}) {
  return await requestJson(`${BACKEND_API_BASE_URL}/api/library/snapshot`, {
    timeoutMs,
  });
}

export async function pushLibrarySnapshot(items, { timeoutMs = 5000, keepalive = false } = {}) {
  return await requestJson(`${BACKEND_API_BASE_URL}/api/library/snapshot`, {
    method: "PUT",
    body: { items: Array.isArray(items) ? items : [] },
    timeoutMs,
    keepalive,
  });
}

export async function pushLibrarySummaryBatch(items, { timeoutMs = 5000, keepalive = false } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return { count: 0 };
  }

  return await requestJson(`${BACKEND_API_BASE_URL}/api/library/summary/batch`, {
    method: "POST",
    body: { items },
    timeoutMs,
    keepalive,
  });
}

export async function pushLibraryQuizStateBatch(items, { timeoutMs = 5000, keepalive = false } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return { count: 0 };
  }

  return await requestJson(`${BACKEND_API_BASE_URL}/api/library/quiz-state/batch`, {
    method: "POST",
    body: { items },
    timeoutMs,
    keepalive,
  });
}
