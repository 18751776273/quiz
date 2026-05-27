import { DB } from "./db";
import { fetchAllProgress, pushProgressBatch } from "./progressApi";
import { pb, getCurrentUser } from "./pb";

const META_KEYS = {
  lastUserId: "progress_sync_last_user_id",
  lastPullAt: "progress_sync_last_pull_at",
};

const IDLE_FLUSH_MS = 12000;

let idleTimer = null;
let bootPromise = null;
let flushPromise = null;
let lifecycleBound = false;

const getCurrentUserId = () => getCurrentUser()?.id || "";

const canSync = () => {
  return pb.authStore?.isValid && !!getCurrentUserId();
};

const clearIdleTimer = () => {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
};

async function reconcileAccount() {
  const currentUserId = getCurrentUserId();
  const lastUserId = await DB.getMeta(META_KEYS.lastUserId);

  if (currentUserId === lastUserId) {
    return;
  }

  await DB.clearAllRecords();
  await DB.clearPendingChanges();
  await DB.setMeta(META_KEYS.lastUserId, currentUserId || "");
  await DB.setMeta(META_KEYS.lastPullAt, 0);
}

async function pullFullSnapshot({ timeoutMs = 5000 } = {}) {
  if (!canSync() || !navigator.onLine) return false;

  const pending = await DB.getPendingChanges();
  if (pending.length > 0) return false;

  const remoteRecords = await fetchAllProgress({ timeoutMs });
  await DB.replaceAllRecords(remoteRecords);
  await DB.setMeta(META_KEYS.lastPullAt, Date.now());

  return true;
}

function bindLifecycle() {
  if (lifecycleBound || typeof window === "undefined") return;
  lifecycleBound = true;

  window.addEventListener("online", () => {
    void flushProgressNow({
      timeoutMs: 5000,
      includePull: true,
      reason: "online",
    }).catch(() => false);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      void flushProgressNow({
        timeoutMs: 2000,
        keepalive: true,
        includePull: false,
        reason: "hidden",
      }).catch(() => false);
      return;
    }

    void flushProgressNow({
      timeoutMs: 4000,
      includePull: true,
      reason: "visible",
    }).catch(() => false);
  });

  window.addEventListener("pagehide", () => {
    void flushProgressNow({
      timeoutMs: 2000,
      keepalive: true,
      includePull: false,
      reason: "pagehide",
    }).catch(() => false);
  });
}

export async function ensureProgressReadyForCurrentUser({ forcePull = true } = {}) {
  if (!canSync()) return false;

  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    await reconcileAccount();
    bindLifecycle();

    const pending = await DB.getPendingChanges();
    if (pending.length > 0) {
      await flushProgressNow({
        timeoutMs: 4000,
        includePull: false,
        reason: "boot-pending",
      }).catch(() => false);
    }

    if (forcePull && navigator.onLine) {
      await pullFullSnapshot({ timeoutMs: 4000 }).catch(() => false);
    }

    return true;
  })();

  try {
    return await bootPromise;
  } finally {
    bootPromise = null;
  }
}

export function scheduleProgressSync() {
  clearIdleTimer();

  idleTimer = window.setTimeout(() => {
    void flushProgressNow({
      timeoutMs: 4000,
      includePull: false,
      reason: "idle",
    }).catch(() => false);
  }, IDLE_FLUSH_MS);
}

export async function trackProgressUpsert(record) {
  if (!canSync()) return false;

  await DB.queuePendingChange({
    id: record.id,
    op: "upsert",
    selected: record.selected ?? "",
    isCorrect: !!record.isCorrect,
    starred: !!record.starred,
    timestamp: Number(record.timestamp || Date.now()),
    queuedAt: Date.now(),
  });

  scheduleProgressSync();
  return true;
}

export async function trackProgressDeletes(questionIds = []) {
  if (!Array.isArray(questionIds) || questionIds.length === 0) return;
  if (!canSync()) return false;

  await Promise.all(
    questionIds.map((id) =>
      DB.queuePendingChange({
        id,
        op: "delete",
        timestamp: Date.now(),
        queuedAt: Date.now(),
      })
    )
  );

  scheduleProgressSync();
  return true;
}

export async function flushProgressNow({
  timeoutMs = 5000,
  keepalive = false,
  includePull = false,
} = {}) {
  if (!canSync() || !navigator.onLine) return false;

  if (flushPromise) return flushPromise;

  clearIdleTimer();

  flushPromise = (async () => {
    const changes = await DB.getPendingChanges();

    if (changes.length > 0) {
      await pushProgressBatch(changes, {
        timeoutMs,
        keepalive,
      });
      await DB.removePendingChanges(changes.map((item) => item.id));
    }

    if (includePull) {
      await pullFullSnapshot({ timeoutMs });
    }

    return true;
  })();

  try {
    return await flushPromise;
  } finally {
    flushPromise = null;
  }
}

export async function flushProgressBeforeLeave() {
  return await Promise.race([
    flushProgressNow({
      timeoutMs: 2500,
      includePull: false,
      reason: "leave",
    }),
    new Promise((resolve) => {
      window.setTimeout(() => resolve(false), 2500);
    }),
  ]);
}

export async function clearProgressSession() {
  clearIdleTimer();
  await DB.clearAllRecords();
  await DB.clearPendingChanges();
  await DB.setMeta(META_KEYS.lastUserId, "");
  await DB.setMeta(META_KEYS.lastPullAt, 0);
}
