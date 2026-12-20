/**
 * Isolated storage helpers for subscription ownership metadata and local notification history.
 * Management tokens are NEVER stored in IndexedDB history, URLs, or console logs.
 */

const SUB_META_KEY = "zerovis.notification.subscription.v1";
const FALLBACK_HISTORY_KEY = "zerovis.notification.history.v1";
const HISTORY_DB_NAME = "zerovis-notifications-db";
const HISTORY_DB_VERSION = 2;
const STORE_HISTORY = "history";
const STORE_SEGMENT_ORDER = "segmentOrder";
const STORE_SEEN_EVENTS = "seenEvents";
const MAX_HISTORY_RECORDS = 25;

export function readSubscriptionMeta(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(SUB_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeSubscriptionMeta(meta, storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (!storage || !meta) return;
  const sanitized = {
    subscriptionId: meta.subscriptionId || null,
    managementToken: meta.managementToken || null,
    corridorId: meta.corridorId || "yamuna-expressway",
    language: meta.language || "en-IN",
    minSeverity: meta.minSeverity || "PATCHY_FOG",
    enabled: Boolean(meta.enabled),
    revision: Number(meta.revision || 1),
    expiresAtMs: Number(meta.expiresAtMs || 0),
    lastRenewedAtMs: Number(meta.lastRenewedAtMs || Date.now()),
    vapidPublicKey: meta.vapidPublicKey || null,
    pendingUnsubscribe: Boolean(meta.pendingUnsubscribe),
  };
  try {
    storage.setItem(SUB_META_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota or private-mode security errors
  }
}

export function clearSubscriptionMeta(storage = typeof localStorage !== "undefined" ? localStorage : null) {
  if (!storage) return;
  try {
    storage.removeItem(SUB_META_KEY);
  } catch {
    // Ignore storage access errors
  }
}

function openHistoryDb(idbFactory = typeof indexedDB !== "undefined" ? indexedDB : null) {
  return new Promise((resolve, reject) => {
    if (!idbFactory) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = idbFactory.open(HISTORY_DB_NAME, HISTORY_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_HISTORY)) {
        db.createObjectStore(STORE_HISTORY, { keyPath: "eventId" });
      }
      if (!db.objectStoreNames.contains(STORE_SEGMENT_ORDER)) {
        db.createObjectStore(STORE_SEGMENT_ORDER, { keyPath: "segmentKey" });
      }
      if (!db.objectStoreNames.contains(STORE_SEEN_EVENTS)) {
        db.createObjectStore(STORE_SEEN_EVENTS, { keyPath: "eventId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB error"));
  });
}

function sanitizeHistoryRecord(record) {
  const eventId = String(record.eventId);
  const inferredSource =
    record.source === "local" || record.source === "remote"
      ? record.source
      : /#(local|demo)-/.test(eventId)
        ? "local"
        : "remote";
  const inferredCategory =
    typeof record.category === "string" && record.category.trim()
      ? record.category.trim()
      : record.severity === "PILEUP_RISK"
        ? "pileup"
        : "fog";

  return {
    eventId,
    title: String(record.title || ""),
    body: String(record.body || ""),
    severity: String(record.severity || "PATCHY_FOG"),
    category: inferredCategory,
    source: inferredSource,
    corridorId: String(record.corridorId || ""),
    geohash: String(record.geohash || ""),
    language: String(record.language || "en-IN"),
    occurredAtMs: Number(record.occurredAtMs || 0),
    expiresAtMs: Number(record.expiresAtMs || 0),
    receivedAtMs: Number(record.receivedAtMs || Date.now()),
    transitionVersion:
      typeof record.transitionVersion === "number" ? record.transitionVersion : null,
    resetGeneration:
      typeof record.resetGeneration === "number" ? record.resetGeneration : null,
    simulation: Boolean(record.simulation),
    historical: true,
  };
}

export async function readNotificationHistory(options = {}) {
  const idbFactory = options.idbFactory ?? (typeof indexedDB !== "undefined" ? indexedDB : null);
  const storage = options.storage ?? (typeof localStorage !== "undefined" ? localStorage : null);

  if (idbFactory) {
    try {
      const db = await openHistoryDb(idbFactory);
      const items = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_HISTORY, "readonly");
        const req = tx.objectStore(STORE_HISTORY).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => reject(req.error);
      });
      if (typeof db.close === "function") db.close();
      return items
        .map(sanitizeHistoryRecord)
        .sort((a, b) => b.receivedAtMs - a.receivedAtMs)
        .slice(0, MAX_HISTORY_RECORDS);
    } catch {
      // Fallback below
    }
  }

  if (!storage) return [];
  try {
    const raw = storage.getItem(FALLBACK_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(sanitizeHistoryRecord)
      .sort((a, b) => b.receivedAtMs - a.receivedAtMs)
      .slice(0, MAX_HISTORY_RECORDS);
  } catch {
    return [];
  }
}

export async function appendLocalHistoryRecord(record, options = {}) {
  const idbFactory = options.idbFactory ?? (typeof indexedDB !== "undefined" ? indexedDB : null);
  const storage = options.storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  const clean = sanitizeHistoryRecord(record);

  const current = await readNotificationHistory({ idbFactory, storage });
  if (current.some((item) => item.eventId === clean.eventId)) {
    return current;
  }

  const next = [clean, ...current]
    .sort((a, b) => b.receivedAtMs - a.receivedAtMs)
    .slice(0, MAX_HISTORY_RECORDS);

  if (idbFactory) {
    try {
      const db = await openHistoryDb(idbFactory);
      const toDelete = current.slice(MAX_HISTORY_RECORDS - 1);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_HISTORY, "readwrite");
        const store = tx.objectStore(STORE_HISTORY);
        store.put(clean);
        for (const old of toDelete) {
          if (old.eventId !== clean.eventId) {
            store.delete(old.eventId);
          }
        }
        tx.oncomplete = () => {
          if (typeof db.close === "function") db.close();
          resolve();
        };
        tx.onerror = () => {
          if (typeof db.close === "function") db.close();
          reject(tx.error);
        };
      });
      return next;
    } catch {
      // Fallback below
    }
  }

  if (storage) {
    storage.setItem(FALLBACK_HISTORY_KEY, JSON.stringify(next));
  }
  return next;
}

export async function clearNotificationHistory(options = {}) {
  const idbFactory = options.idbFactory ?? (typeof indexedDB !== "undefined" ? indexedDB : null);
  const storage = options.storage ?? (typeof localStorage !== "undefined" ? localStorage : null);

  if (idbFactory) {
    try {
      const db = await openHistoryDb(idbFactory);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_HISTORY, "readwrite");
        tx.objectStore(STORE_HISTORY).clear();
        tx.oncomplete = () => {
          if (typeof db.close === "function") db.close();
          resolve();
        };
        tx.onerror = () => {
          if (typeof db.close === "function") db.close();
          reject(tx.error);
        };
      });
    } catch {
      // Ignore fallback
    }
  }
  if (storage) {
    storage.removeItem(FALLBACK_HISTORY_KEY);
  }
}

export { MAX_HISTORY_RECORDS, SUB_META_KEY };
