import { DB } from "./db";
import {
  fetchLibrarySnapshot,
  pushLibrarySnapshot,
  pushLibrarySummaryBatch,
  pushLibraryQuizStateBatch,
} from "./libraryApi";
import { pb, getCurrentUser } from "./pb";

const META_KEYS = {
  lastUserId: "library_sync_last_user_id",
  localSnapshot: "library_sync_local_snapshot",
  pendingSnapshot: "library_sync_pending_snapshot",
  pendingSummaryJobs: "library_sync_pending_summary_jobs",
  pendingQuizStates: "library_sync_pending_quiz_states",
};

const LEGACY_LS_KEY = "subscribed_qbanks";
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

const normalizeQuizState = (state = {}) => {
  const safe = state && typeof state === "object" ? state : {};
  const rawPositions = safe.positions && typeof safe.positions === "object" ? safe.positions : {};
  const positions = {};

  Object.entries(rawPositions).forEach(([chapterId, filters]) => {
    if (!chapterId || !filters || typeof filters !== "object") return;
    const nextFilters = {};

    Object.entries(filters).forEach(([filterKey, questionId]) => {
      const fk = String(filterKey || "").trim();
      const qid = String(questionId || "").trim();
      if (!fk || !qid) return;
      nextFilters[fk] = qid;
    });

    if (Object.keys(nextFilters).length > 0) {
      positions[String(chapterId)] = nextFilters;
    }
  });

  const rawFilterConfigs = safe.filterConfigs && typeof safe.filterConfigs === "object" ? safe.filterConfigs : {};
  const filterConfigs = {};

  Object.entries(rawFilterConfigs).forEach(([filterKey, cfg]) => {
    const fk = String(filterKey || "").trim();
    if (!fk || !cfg || typeof cfg !== "object") return;
    filterConfigs[fk] = {
      startMode: String(cfg.startMode || "").trim() || undefined,
      includeChoice: cfg.includeChoice === false ? false : true,
      includeEssay: cfg.includeEssay === false ? false : true,
    };
  });

  return {
    lastChapterId: String(safe.lastChapterId || "").trim(),
    lastFilter: String(safe.lastFilter || "").trim(),
    shuffleQ: !!safe.shuffleQ,
    shuffleO: !!safe.shuffleO,
    filterConfigs,
    positions,
  };
};

const mergeQuizState = (baseState = {}, patchState = {}) => {
  const base = normalizeQuizState(baseState);
  const patch = normalizeQuizState(patchState);

  const positions = { ...base.positions };
  Object.entries(patch.positions || {}).forEach(([chapterId, filters]) => {
    positions[chapterId] = {
      ...(positions[chapterId] || {}),
      ...(filters || {}),
    };
  });

  const filterConfigs = {
    ...(base.filterConfigs || {}),
    ...(patch.filterConfigs || {}),
  };

  return normalizeQuizState({
    ...base,
    ...patch,
    lastChapterId: patch.lastChapterId || base.lastChapterId || "",
    lastFilter: patch.lastFilter || base.lastFilter || "",
    shuffleQ: patch.shuffleQ ?? base.shuffleQ,
    shuffleO: patch.shuffleO ?? base.shuffleO,
    filterConfigs,
    positions,
  });
};

const normalizeSnapshot = (items = []) => {
  const seen = new Set();

  return (Array.isArray(items) ? items : [])
    .map((item, index) => ({
      subscribeId: String(item?.subscribeId || "").trim(),
      bankName: String(item?.bankName || "").trim(),
      sourceKey: String(item?.sourceKey || "unknown").trim() || "unknown",
      sourceLabel: String(item?.sourceLabel || "未知来源").trim() || "未知来源",
      order: Number.isFinite(Number(item?.order)) ? Number(item.order) : index,
      totalQuestions: Math.max(Number(item?.totalQuestions || 0), 0),
      chapterCount: Math.max(Number(item?.chapterCount || 0), 0),
      doneCount: Math.max(Number(item?.doneCount || 0), 0),
      summaryClientTimestamp: Math.max(Number(item?.summaryClientTimestamp || 0), 0),
      summaryUpdatedAt: item?.summaryUpdatedAt || null,
      quizState: normalizeQuizState(item?.quizState || {}),
      quizStateClientTimestamp: Math.max(Number(item?.quizStateClientTimestamp || 0), 0),
      quizStateUpdatedAt: item?.quizStateUpdatedAt || null,
    }))
    .filter((item) => {
      if (!item.subscribeId) return false;
      if (seen.has(item.subscribeId)) return false;
      seen.add(item.subscribeId);
      return true;
    })
    .sort((a, b) => a.order - b.order)
    .map((item, index) => ({
      ...item,
      order: index,
    }));
};

const normalizeSummaryJobs = (items = []) => {
  const seen = new Set();

  return (Array.isArray(items) ? items : [])
    .map((item) => ({
      subscribeId: String(item?.subscribeId || "").trim(),
      queuedAt: Math.max(Number(item?.queuedAt || 0), 0),
    }))
    .filter((item) => {
      if (!item.subscribeId) return false;
      if (seen.has(item.subscribeId)) return false;
      seen.add(item.subscribeId);
      return true;
    })
    .sort((a, b) => a.queuedAt - b.queuedAt);
};

const normalizePendingQuizStates = (items = []) => {
  const seen = new Set();

  return (Array.isArray(items) ? items : [])
    .map((item) => ({
      subscribeId: String(item?.subscribeId || "").trim(),
      quizState: normalizeQuizState(item?.quizState || {}),
      clientTimestamp: Math.max(Number(item?.clientTimestamp || 0), 0),
    }))
    .filter((item) => {
      if (!item.subscribeId) return false;
      if (seen.has(item.subscribeId)) return false;
      seen.add(item.subscribeId);
      return true;
    });
};

const readLegacyLocalSubscribedIds = () => {
  try {
    const raw = localStorage.getItem(LEGACY_LS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.map((x) => String(x || "").trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
};

const writeLegacyLocalSubscribedIds = (items) => {
  try {
    const ids = normalizeSnapshot(items).map((item) => item.subscribeId);
    localStorage.setItem(LEGACY_LS_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
};

export async function getLocalLibrarySnapshot() {
  const value = await DB.getMeta(META_KEYS.localSnapshot);
  return normalizeSnapshot(value || []);
}

export async function getLocalLibraryItem(subscribeId) {
  const normalizedSubscribeId = String(subscribeId || "").trim();
  if (!normalizedSubscribeId) return null;
  const snapshot = await getLocalLibrarySnapshot();
  return snapshot.find((item) => item.subscribeId === normalizedSubscribeId) || null;
}

async function setLocalLibrarySnapshot(items) {
  const normalized = normalizeSnapshot(items);
  await DB.setMeta(META_KEYS.localSnapshot, normalized);
  writeLegacyLocalSubscribedIds(normalized);
  return normalized;
}

async function patchLocalLibrarySummary(summary) {
  if (!summary?.subscribeId) return null;

  const current = await getLocalLibrarySnapshot();
  const next = current.map((item) => {
    if (item.subscribeId !== summary.subscribeId) return item;
    return {
      ...item,
      totalQuestions: Math.max(Number(summary.totalQuestions || 0), 0),
      chapterCount: Math.max(Number(summary.chapterCount || 0), 0),
      doneCount: Math.max(Number(summary.doneCount || 0), 0),
      summaryClientTimestamp: Math.max(Number(summary.clientTimestamp || 0), 0),
      summaryUpdatedAt: new Date().toISOString(),
    };
  });

  await setLocalLibrarySnapshot(next);
  return next;
}

async function patchLocalLibraryQuizState(payload) {
  if (!payload?.subscribeId) return null;

  const current = await getLocalLibrarySnapshot();
  const next = current.map((item) => {
    if (item.subscribeId !== payload.subscribeId) return item;
    return {
      ...item,
      quizState: normalizeQuizState(payload.quizState || {}),
      quizStateClientTimestamp: Math.max(Number(payload.clientTimestamp || 0), 0),
      quizStateUpdatedAt: new Date().toISOString(),
    };
  });

  await setLocalLibrarySnapshot(next);
  return next;
}

async function getPendingLibrarySnapshot() {
  const value = await DB.getMeta(META_KEYS.pendingSnapshot);
  return normalizeSnapshot(value || []);
}

async function setPendingLibrarySnapshot(items) {
  const normalized = normalizeSnapshot(items);
  await DB.setMeta(META_KEYS.pendingSnapshot, normalized);
  return normalized;
}

async function clearPendingLibrarySnapshot() {
  await DB.setMeta(META_KEYS.pendingSnapshot, []);
}

async function getPendingSummaryJobs() {
  const value = await DB.getMeta(META_KEYS.pendingSummaryJobs);
  return normalizeSummaryJobs(value || []);
}

async function setPendingSummaryJobs(items) {
  const normalized = normalizeSummaryJobs(items);
  await DB.setMeta(META_KEYS.pendingSummaryJobs, normalized);
  return normalized;
}

async function clearPendingSummaryJobs(subscribeIds = null) {
  if (!Array.isArray(subscribeIds) || subscribeIds.length === 0) {
    await DB.setMeta(META_KEYS.pendingSummaryJobs, []);
    return;
  }

  const current = await getPendingSummaryJobs();
  const blocked = new Set(subscribeIds.map((id) => String(id || "").trim()).filter(Boolean));
  await setPendingSummaryJobs(current.filter((item) => !blocked.has(item.subscribeId)));
}

async function getPendingQuizStates() {
  const value = await DB.getMeta(META_KEYS.pendingQuizStates);
  return normalizePendingQuizStates(value || []);
}

async function setPendingQuizStates(items) {
  const normalized = normalizePendingQuizStates(items);
  await DB.setMeta(META_KEYS.pendingQuizStates, normalized);
  return normalized;
}

async function upsertPendingQuizState(payload) {
  const current = await getPendingQuizStates();
  const filtered = current.filter((item) => item.subscribeId !== payload.subscribeId);
  filtered.push({
    subscribeId: payload.subscribeId,
    quizState: normalizeQuizState(payload.quizState || {}),
    clientTimestamp: Math.max(Number(payload.clientTimestamp || 0), 0),
  });
  await setPendingQuizStates(filtered);
}

async function clearPendingQuizStates(subscribeIds = null) {
  if (!Array.isArray(subscribeIds) || subscribeIds.length === 0) {
    await DB.setMeta(META_KEYS.pendingQuizStates, []);
    return;
  }

  const current = await getPendingQuizStates();
  const blocked = new Set(subscribeIds.map((id) => String(id || "").trim()).filter(Boolean));
  await setPendingQuizStates(current.filter((item) => !blocked.has(item.subscribeId)));
}

async function reconcileAccount() {
  const currentUserId = getCurrentUserId();
  const lastUserId = await DB.getMeta(META_KEYS.lastUserId);

  if (currentUserId === lastUserId) {
    return;
  }

  await DB.clearAllSubjectsAndQuestions();
  await DB.setMeta(META_KEYS.localSnapshot, []);
  await DB.setMeta(META_KEYS.pendingSnapshot, []);
  await DB.setMeta(META_KEYS.pendingSummaryJobs, []);
  await DB.setMeta(META_KEYS.pendingQuizStates, []);
  await DB.setMeta(META_KEYS.lastUserId, currentUserId || "");
}

async function migrateLegacyLocalSnapshotIfNeeded() {
  const current = await getLocalLibrarySnapshot();
  if (current.length > 0) return current;

  const legacyIds = readLegacyLocalSubscribedIds();
  if (legacyIds.length === 0) return [];

  const migrated = legacyIds.map((subscribeId, index) => ({
    subscribeId,
    bankName: "",
    sourceKey: "unknown",
    sourceLabel: "未知来源",
    order: index,
    totalQuestions: 0,
    chapterCount: 0,
    doneCount: 0,
    summaryClientTimestamp: 0,
    summaryUpdatedAt: null,
    quizState: {},
    quizStateClientTimestamp: 0,
    quizStateUpdatedAt: null,
  }));

  await setLocalLibrarySnapshot(migrated);
  await setPendingLibrarySnapshot(migrated);

  return migrated;
}

async function pruneLocalSubjectsBySnapshot(snapshot) {
  const allowed = new Set(normalizeSnapshot(snapshot).map((item) => item.subscribeId));
  const localSubjects = await DB.getSubjects();

  for (const subject of localSubjects) {
    const subscribeId = String(subject?.subscribeId || "").trim();
    if (!subscribeId) continue;
    if (allowed.has(subscribeId)) continue;

    await DB.deleteSubjectKeepRecords(subject);
  }
}

async function pullFullSnapshot({ timeoutMs = 5000 } = {}) {
  if (!canSync() || !navigator.onLine) return false;

  const pendingSnapshot = await getPendingLibrarySnapshot();
  if (pendingSnapshot.length > 0) return false;

  const remoteItems = normalizeSnapshot(await fetchLibrarySnapshot({ timeoutMs }));

  if (remoteItems.length === 0) {
    const migrated = await migrateLegacyLocalSnapshotIfNeeded();
    if (migrated.length > 0) {
      await pushLibrarySnapshot(migrated, { timeoutMs });
      await clearPendingLibrarySnapshot();
      await pruneLocalSubjectsBySnapshot(migrated);
      return true;
    }
  }

  await setLocalLibrarySnapshot(remoteItems);
  await pruneLocalSubjectsBySnapshot(remoteItems);
  return true;
}

async function computeLibrarySummaryBySubscribeId(subscribeId) {
  const normalizedSubscribeId = String(subscribeId || "").trim();
  if (!normalizedSubscribeId) return null;

  const subjects = await DB.getSubjects();
  const matched = (subjects || []).filter(
    (item) => String(item?.subscribeId || "").trim() === normalizedSubscribeId
  );

  if (matched.length === 0) {
    return null;
  }

  let totalQuestions = 0;
  let chapterCount = 0;
  let doneCount = 0;

  for (const subject of matched) {
    const chapters = Array.isArray(subject?.chapters) ? subject.chapters : [];
    chapterCount += chapters.length;
    totalQuestions += Number(subject?.totalQuestions || 0) ||
      chapters.reduce((sum, chap) => sum + Number(chap?.count || 0), 0);

    const chapterStats = await DB.getChapterStats(chapters);
    doneCount += Object.values(chapterStats || {}).reduce(
      (sum, n) => sum + (Number(n) || 0),
      0
    );
  }

  return {
    subscribeId: normalizedSubscribeId,
    totalQuestions,
    chapterCount,
    doneCount,
    clientTimestamp: Date.now(),
  };
}

async function seedDownloadedSubjectsSummaryIfNeeded() {
  const [snapshot, localSubjects] = await Promise.all([
    getLocalLibrarySnapshot(),
    DB.getSubjects(),
  ]);

  const snapshotMap = new Map(
    (snapshot || []).map((item) => [String(item.subscribeId || "").trim(), item])
  );

  const subscribeIds = Array.from(
    new Set(
      (localSubjects || [])
        .map((subject) => String(subject?.subscribeId || "").trim())
        .filter(Boolean)
    )
  );

  const missingIds = subscribeIds.filter((subscribeId) => {
    const item = snapshotMap.get(subscribeId);
    if (!item) return true;
    const total = Number(item.totalQuestions || 0);
    const chapters = Number(item.chapterCount || 0);
    return total <= 0 || chapters <= 0;
  });

  if (missingIds.length === 0) return false;

  const currentJobs = await getPendingSummaryJobs();
  const nextJobs = [...currentJobs];

  missingIds.forEach((subscribeId) => {
    if (!nextJobs.some((job) => job.subscribeId === subscribeId)) {
      nextJobs.push({
        subscribeId,
        queuedAt: Date.now(),
      });
    }
  });

  await setPendingSummaryJobs(nextJobs);

  if (navigator.onLine) {
    await flushLibraryNow({
      timeoutMs: 4000,
      includePull: true,
      reason: "seed-summary",
    }).catch(() => false);
  }

  return true;
}

function bindLifecycle() {
  if (lifecycleBound || typeof window === "undefined") return;
  lifecycleBound = true;

  window.addEventListener("online", () => {
    void flushLibraryNow({
      timeoutMs: 5000,
      includePull: true,
      reason: "online",
    }).catch(() => false);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      void flushLibraryNow({
        timeoutMs: 2000,
        keepalive: true,
        includePull: false,
        reason: "hidden",
      }).catch(() => false);
      return;
    }

    void flushLibraryNow({
      timeoutMs: 4000,
      includePull: true,
      reason: "visible",
    }).catch(() => false);
  });

  window.addEventListener("pagehide", () => {
    void flushLibraryNow({
      timeoutMs: 2000,
      keepalive: true,
      includePull: false,
      reason: "pagehide",
    }).catch(() => false);
  });
}

export async function ensureLibraryReadyForCurrentUser({ forcePull = true } = {}) {
  if (!canSync()) return false;

  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    await reconcileAccount();
    bindLifecycle();

    const pendingSnapshot = await getPendingLibrarySnapshot();
    const pendingSummaryJobs = await getPendingSummaryJobs();
    const pendingQuizStates = await getPendingQuizStates();

    if (pendingSnapshot.length > 0 || pendingSummaryJobs.length > 0 || pendingQuizStates.length > 0) {
      await flushLibraryNow({
        timeoutMs: 4000,
        includePull: false,
        reason: "boot-pending",
      }).catch(() => false);
    }

    if (forcePull && navigator.onLine) {
      await pullFullSnapshot({ timeoutMs: 4000 }).catch(() => false);
    }

    await seedDownloadedSubjectsSummaryIfNeeded().catch(() => false);

    return true;
  })();

  try {
    return await bootPromise;
  } finally {
    bootPromise = null;
  }
}

export function scheduleLibrarySync() {
  clearIdleTimer();

  idleTimer = window.setTimeout(() => {
    void flushLibraryNow({
      timeoutMs: 4000,
      includePull: false,
      reason: "idle",
    }).catch(() => false);
  }, IDLE_FLUSH_MS);
}

export async function replaceLibrarySnapshot(items, { sync = true } = {}) {
  const normalized = await setLocalLibrarySnapshot(items);
  if (!canSync()) return normalized;

  await setPendingLibrarySnapshot(normalized);
  scheduleLibrarySync();

  if (sync && navigator.onLine) {
    await flushLibraryNow({
      timeoutMs: 4000,
      includePull: false,
      reason: "local-replace",
    }).catch(() => false);
  }

  return normalized;
}

export async function addLibraryItem(item) {
  const current = await getLocalLibrarySnapshot();
  if (current.some((x) => x.subscribeId === item.subscribeId)) return current;

  const next = [
    ...current,
    {
      subscribeId: item.subscribeId,
      bankName: item.bankName || "",
      sourceKey: item.sourceKey || "unknown",
      sourceLabel: item.sourceLabel || "未知来源",
      order: current.length,
      totalQuestions: 0,
      chapterCount: 0,
      doneCount: 0,
      summaryClientTimestamp: 0,
      summaryUpdatedAt: null,
      quizState: {},
      quizStateClientTimestamp: 0,
      quizStateUpdatedAt: null,
    },
  ];

  return await replaceLibrarySnapshot(next);
}

export async function removeLibraryItem(subscribeId) {
  const current = await getLocalLibrarySnapshot();
  const next = current
    .filter((item) => item.subscribeId !== subscribeId)
    .map((item, index) => ({
      ...item,
      order: index,
    }));

  await clearPendingSummaryJobs([subscribeId]);
  await clearPendingQuizStates([subscribeId]);
  return await replaceLibrarySnapshot(next);
}

export async function reorderLibraryItem(index, direction) {
  const current = await getLocalLibrarySnapshot();
  const nextIndex = index + direction;
  if (nextIndex < 0 || nextIndex >= current.length) return current;

  const next = [...current];
  [next[index], next[nextIndex]] = [next[nextIndex], next[index]];

  return await replaceLibrarySnapshot(
    next.map((item, idx) => ({
      ...item,
      order: idx,
    }))
  );
}

export async function queueLibrarySummaryRefresh(subscribeId, { sync = false } = {}) {
  const normalizedSubscribeId = String(subscribeId || "").trim();
  if (!normalizedSubscribeId) return false;

  if (!canSync()) {
    const summary = await computeLibrarySummaryBySubscribeId(normalizedSubscribeId);
    if (summary) {
      await patchLocalLibrarySummary(summary);
    }
    return true;
  }

  const current = await getPendingSummaryJobs();
  const exists = current.some((item) => item.subscribeId === normalizedSubscribeId);

  if (!exists) {
    await setPendingSummaryJobs([
      ...current,
      {
        subscribeId: normalizedSubscribeId,
        queuedAt: Date.now(),
      },
    ]);
  }

  scheduleLibrarySync();

  if (sync && navigator.onLine) {
    await flushLibraryNow({
      timeoutMs: 4000,
      includePull: false,
      reason: "summary-refresh",
    }).catch(() => false);
  }

  return true;
}

export async function queueLibraryQuizStateMerge(subscribeId, patch, { sync = false } = {}) {
  const normalizedSubscribeId = String(subscribeId || "").trim();
  if (!normalizedSubscribeId) return null;

  const currentItem = await getLocalLibraryItem(normalizedSubscribeId);
  if (!currentItem) return null;

  const mergedQuizState = mergeQuizState(currentItem.quizState || {}, patch || {});
  const payload = {
    subscribeId: normalizedSubscribeId,
    quizState: mergedQuizState,
    clientTimestamp: Date.now(),
  };

  await patchLocalLibraryQuizState(payload);
  if (!canSync()) return mergedQuizState;

  await upsertPendingQuizState(payload);
  scheduleLibrarySync();

  if (sync && navigator.onLine) {
    await flushLibraryNow({
      timeoutMs: 4000,
      includePull: false,
      reason: "quiz-state",
    }).catch(() => false);
  }

  return mergedQuizState;
}

export async function flushLibraryNow({
  timeoutMs = 5000,
  keepalive = false,
  includePull = false,
} = {}) {
  if (!canSync() || !navigator.onLine) return false;

  if (flushPromise) return flushPromise;

  clearIdleTimer();

  flushPromise = (async () => {
    const pendingSnapshot = await getPendingLibrarySnapshot();

    if (pendingSnapshot.length > 0) {
      await pushLibrarySnapshot(pendingSnapshot, {
        timeoutMs,
        keepalive,
      });
      await clearPendingLibrarySnapshot();
    }

    const pendingSummaryJobs = await getPendingSummaryJobs();

    if (pendingSummaryJobs.length > 0) {
      const summaries = [];
      const handledIds = [];

      for (const job of pendingSummaryJobs) {
        const summary = await computeLibrarySummaryBySubscribeId(job.subscribeId);
        handledIds.push(job.subscribeId);

        if (summary) {
          summaries.push(summary);
          await patchLocalLibrarySummary(summary);
        }
      }

      if (summaries.length > 0) {
        await pushLibrarySummaryBatch(summaries, {
          timeoutMs,
          keepalive,
        });
      }

      await clearPendingSummaryJobs(handledIds);
    }

    const pendingQuizStates = await getPendingQuizStates();
    if (pendingQuizStates.length > 0) {
      await pushLibraryQuizStateBatch(pendingQuizStates, {
        timeoutMs,
        keepalive,
      });
      await clearPendingQuizStates(pendingQuizStates.map((item) => item.subscribeId));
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

export async function clearLibrarySession() {
  clearIdleTimer();
  await DB.clearAllSubjectsAndQuestions();
  await DB.setMeta(META_KEYS.localSnapshot, []);
  await DB.setMeta(META_KEYS.pendingSnapshot, []);
  await DB.setMeta(META_KEYS.pendingSummaryJobs, []);
  await DB.setMeta(META_KEYS.pendingQuizStates, []);
  await DB.setMeta(META_KEYS.lastUserId, "");
  writeLegacyLocalSubscribedIds([]);
}
