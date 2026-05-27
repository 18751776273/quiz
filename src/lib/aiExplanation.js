import { BACKEND_API_BASE_URL } from "./apiBase";
import { pb } from "./pb";

const buildHeaders = () => {
  const headers = {
    Accept: "text/event-stream",
    "Content-Type": "application/json",
  };

  if (pb.authStore?.token) {
    headers.Authorization = `Bearer ${pb.authStore.token}`;
  }

  return headers;
};

const parseSseEvent = (rawEvent) => {
  const lines = String(rawEvent || "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd());

  let type = "message";
  const dataLines = [];

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith(":")) continue;
    if (line.startsWith("event:")) {
      type = line.slice(6).trim() || "message";
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  const rawData = dataLines.join("\n");
  let data = rawData;

  if (rawData) {
    try {
      data = JSON.parse(rawData);
    } catch {
      data = rawData;
    }
  }

  return { type, data };
};

export async function streamAiExplanation(payload, { signal, onEvent } = {}) {
  const res = await fetch(`${BACKEND_API_BASE_URL}/api/ai-explanations/stream`, {
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    throw new Error(`AI解析接口异常：${res.status}`);
  }

  if (!res.body) {
    throw new Error("AI解析接口未返回流数据");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const emit = (evt) => {
    if (typeof onEvent === "function") {
      onEvent(evt);
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });

    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() || "";

    for (const part of parts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      emit(parseSseEvent(trimmed));
    }

    if (done) break;
  }

  if (buffer.trim()) {
    emit(parseSseEvent(buffer.trim()));
  }
}