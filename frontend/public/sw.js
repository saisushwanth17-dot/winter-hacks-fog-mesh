/* ZeroVis Service Worker (Manual PWA + Web Push Lifecycle) */
"use strict";

const SW_CACHE_PREFIX = "zerovis-shell-";
const SW_CACHE_VERSION = "zerovis-shell-v1";
const SHELL_ASSETS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];

const NO_CACHE_API_PREFIXES = [
  "/telemetry",
  "/corridor/",
  "/voice/",
  "/notifications/",
];

const VALID_CORRIDORS = new Set([
  "yamuna-expressway",
  "agra-lucknow",
  "nh-44",
]);
const VALID_SEVERITIES = new Set(["PATCHY_FOG", "PILEUP_RISK"]);
const VALID_LANGUAGES = new Set(["en-IN", "hi-IN"]);

const HISTORY_DB_NAME = "zerovis-notifications-db";
const HISTORY_DB_VERSION = 2;
const STORE_HISTORY = "history";
const STORE_SEGMENT_ORDER = "segmentOrder";
const STORE_SEEN_EVENTS = "seenEvents";
const MAX_HISTORY_RECORDS = 25;
const MAX_SEEN_RECORDS = 200;

let pushQueue = Promise.resolve();
const fallbackSeenMap = new Map();
const fallbackOrderMap = new Map();

function isNoCachePath(pathname) {
  return NO_CACHE_API_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix)
  );
}

function validatePushPayload(payload, nowMs) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { valid: false, reason: "INVALID_OBJECT" };
  }
  if (payload.schemaVersion !== "1.0") {
    return { valid: false, reason: "UNSUPPORTED_SCHEMA" };
  }
  if (payload.simulation !== true) {
    return { valid: false, reason: "MISSING_SIMULATION_FLAG" };
  }
  if (typeof payload.eventId !== "string" || !payload.eventId.trim()) {
    return { valid: false, reason: "MISSING_EVENT_ID" };
  }
  if (typeof payload.title !== "string" || !payload.title.trim()) {
    return { valid: false, reason: "MISSING_TITLE" };
  }
  if (typeof payload.body !== "string" || !payload.body.trim()) {
    return { valid: false, reason: "MISSING_BODY" };
  }
  if (!VALID_CORRIDORS.has(payload.corridorId)) {
    return { valid: false, reason: "UNSUPPORTED_CORRIDOR" };
  }
  if (!VALID_SEVERITIES.has(payload.severity)) {
    return { valid: false, reason: "UNSUPPORTED_SEVERITY" };
  }
  if (!VALID_LANGUAGES.has(payload.language)) {
    return { valid: false, reason: "UNSUPPORTED_LANGUAGE" };
  }
  if (
    !Number.isFinite(payload.occurredAtMs) ||
    payload.occurredAtMs <= 0 ||
    !Number.isFinite(payload.expiresAtMs) ||
    payload.expiresAtMs <= payload.occurredAtMs
  ) {
    return { valid: false, reason: "INVALID_TIMESTAMPS" };
  }
  if (nowMs > payload.expiresAtMs) {
    return { valid: false, reason: "EXPIRED" };
  }
  return { valid: true, reason: null };
}

function isOutOfOrderEvent(payload, priorOrder) {
  if (!priorOrder) return false;
  const incomingGen =
    typeof payload.resetGeneration === "number" ? payload.resetGeneration : null;
  const priorGen =
    typeof priorOrder.resetGeneration === "number"
      ? priorOrder.resetGeneration
      : null;

  if (incomingGen !== null && priorGen !== null) {
    if (incomingGen < priorGen) return true;
    if (incomingGen > priorGen) return false;
  }

  const incomingTrans =
    typeof payload.transitionVersion === "number"
      ? payload.transitionVersion
      : null;
  const priorTrans =
    typeof priorOrder.transitionVersion === "number"
      ? priorOrder.transitionVersion
      : null;

  if (incomingTrans !== null && priorTrans !== null) {
    return incomingTrans < priorTrans;
  }

  return payload.occurredAtMs < priorOrder.occurredAtMs;
}

function openNotificationsDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(HISTORY_DB_NAME, HISTORY_DB_VERSION);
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
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
  });
}

function txRequestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request error"));
  });
}

async function atomicCheckAndRecordPush(record, orderRecord, seenRecord, nowMs) {
  const db = await openNotificationsDb();
  return new Promise((resolve, reject) => {
    let outcome = null;
    const tx = db.transaction(
      [STORE_HISTORY, STORE_SEGMENT_ORDER, STORE_SEEN_EVENTS],
      "readwrite"
    );
    const histStore = tx.objectStore(STORE_HISTORY);
    const orderStore = tx.objectStore(STORE_SEGMENT_ORDER);
    const seenStore = tx.objectStore(STORE_SEEN_EVENTS);

    tx.oncomplete = () => {
      if (typeof db.close === "function") {
        try {
          db.close();
        } catch {
          // ignore
        }
      }
      resolve(outcome || { accepted: true });
    };
    tx.onerror = () => {
      if (typeof db.close === "function") {
        try {
          db.close();
        } catch {
          // ignore
        }
      }
      reject(tx.error || new Error("IndexedDB transaction failed"));
    };

    Promise.all([
      txRequestToPromise(seenStore.get(record.eventId)),
      txRequestToPromise(histStore.get(record.eventId)),
      txRequestToPromise(orderStore.get(orderRecord.segmentKey)),
      txRequestToPromise(histStore.getAll()),
      txRequestToPromise(seenStore.getAll()),
    ])
      .then(([seenMatch, histMatch, priorOrder, allHist, allSeen]) => {
        if (seenMatch || histMatch) {
          outcome = { accepted: false, reason: "DUPLICATE" };
          return;
        }
        if (isOutOfOrderEvent(record, priorOrder)) {
          outcome = { accepted: false, reason: "OUT_OF_ORDER" };
          return;
        }

        // Write history (bounded to MAX_HISTORY_RECORDS)
        const filteredHist = (Array.isArray(allHist) ? allHist : []).filter(
          (item) => item.eventId !== record.eventId
        );
        filteredHist.push(record);
        filteredHist.sort((a, b) => (b.receivedAtMs || 0) - (a.receivedAtMs || 0));
        for (const stale of filteredHist.slice(MAX_HISTORY_RECORDS)) {
          histStore.delete(stale.eventId);
        }
        histStore.put(record);

        // Update monotonic segment order watermark
        orderStore.put(orderRecord);

        // Write bounded dedup memory (evict expired first, then oldest beyond MAX_SEEN_RECORDS)
        const activeSeen = (Array.isArray(allSeen) ? allSeen : []).filter(
          (entry) => {
            if (entry.eventId === seenRecord.eventId) return false;
            if (typeof entry.expiresAtMs === "number" && entry.expiresAtMs <= nowMs) {
              seenStore.delete(entry.eventId);
              return false;
            }
            return true;
          }
        );
        activeSeen.push(seenRecord);
        if (activeSeen.length > MAX_SEEN_RECORDS) {
          activeSeen.sort((a, b) => (b.seenAtMs || 0) - (a.seenAtMs || 0));
          for (const extra of activeSeen.slice(MAX_SEEN_RECORDS)) {
            seenStore.delete(extra.eventId);
          }
        }
        seenStore.put(seenRecord);

        outcome = { accepted: true };
      })
      .catch((err) => {
        outcome = null;
        if (typeof tx.abort === "function") {
          try {
            tx.abort();
          } catch {
            // ignore
          }
        }
        reject(err);
      });
  });
}

async function broadcastToClients(message) {
  if (!self.clients || typeof self.clients.matchAll !== "function") return;
  const list = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  for (const client of list) {
    try {
      client.postMessage(message);
    } catch {
      // Ignore disconnected client
    }
  }
}

async function processPushPayloadInternal(rawText, nowMs = Date.now()) {
  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return { status: "DROPPED", reason: "INVALID_JSON" };
  }

  const check = validatePushPayload(payload, nowMs);
  if (!check.valid) {
    await broadcastToClients({
      type: "ZEROVIS_PUSH_DROPPED",
      reason: check.reason,
      eventId: payload && typeof payload.eventId === "string" ? payload.eventId : null,
    });
    return { status: "DROPPED", reason: check.reason };
  }

  const segmentKey = `${payload.corridorId}#${payload.geohash || "corridor"}`;
  const record = {
    eventId: payload.eventId,
    title: String(payload.title).slice(0, 120),
    body: String(payload.body).slice(0, 300),
    severity: payload.severity,
    corridorId: payload.corridorId,
    geohash: typeof payload.geohash === "string" ? payload.geohash : "",
    language: payload.language,
    occurredAtMs: payload.occurredAtMs,
    expiresAtMs: payload.expiresAtMs,
    receivedAtMs: nowMs,
    transitionVersion:
      typeof payload.transitionVersion === "number"
        ? payload.transitionVersion
        : null,
    resetGeneration:
      typeof payload.resetGeneration === "number"
        ? payload.resetGeneration
        : null,
    simulation: true,
    historical: true,
  };

  const orderRecord = {
    segmentKey,
    lastEventId: payload.eventId,
    occurredAtMs: payload.occurredAtMs,
    transitionVersion: record.transitionVersion,
    resetGeneration: record.resetGeneration,
  };

  const seenRecord = {
    eventId: payload.eventId,
    expiresAtMs: payload.expiresAtMs,
    seenAtMs: nowMs,
  };

  let txDecision = null;
  try {
    txDecision = await atomicCheckAndRecordPush(
      record,
      orderRecord,
      seenRecord,
      nowMs
    );
  } catch {
    // Graceful in-memory fallback if IndexedDB is blocked or fails mid-transaction
    if (fallbackSeenMap.has(payload.eventId)) {
      txDecision = { accepted: false, reason: "DUPLICATE" };
    } else if (isOutOfOrderEvent(record, fallbackOrderMap.get(segmentKey) || null)) {
      txDecision = { accepted: false, reason: "OUT_OF_ORDER" };
    } else {
      fallbackSeenMap.set(payload.eventId, payload.expiresAtMs);
      fallbackOrderMap.set(segmentKey, orderRecord);
      txDecision = { accepted: true };
    }
  }

  if (!txDecision.accepted) {
    await broadcastToClients({
      type: "ZEROVIS_PUSH_DROPPED",
      reason: txDecision.reason,
      eventId: payload.eventId,
    });
    return { status: "DROPPED", reason: txDecision.reason };
  }

  // Mirror into bounded fallback caches even on IDB success
  fallbackSeenMap.set(payload.eventId, payload.expiresAtMs);
  fallbackOrderMap.set(segmentKey, orderRecord);
  if (fallbackSeenMap.size > MAX_SEEN_RECORDS) {
    const firstKey = fallbackSeenMap.keys().next().value;
    if (firstKey) fallbackSeenMap.delete(firstKey);
  }

  const safeTag =
    typeof payload.tag === "string" && /^zerovis-[a-z0-9-]+$/.test(payload.tag)
      ? payload.tag
      : `zerovis-${payload.corridorId}`;

  const notifOptions = {
    body: record.body,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: safeTag,
    renotify: payload.severity === "PILEUP_RISK",
    timestamp: payload.occurredAtMs,
    data: {
      corridorId: record.corridorId,
      geohash: record.geohash,
      eventId: record.eventId,
      severity: record.severity,
      simulation: true,
    },
  };

  if (
    self.registration &&
    typeof self.registration.showNotification === "function"
  ) {
    await self.registration.showNotification(record.title, notifOptions);
  }

  await broadcastToClients({
    type: "ZEROVIS_PUSH_RECEIVED",
    record,
  });

  return { status: "DISPLAYED", record };
}

function processPushPayload(rawText, nowMs = Date.now()) {
  const nextRun = pushQueue.then(
    () => processPushPayloadInternal(rawText, nowMs),
    () => processPushPayloadInternal(rawText, nowMs)
  );
  pushQueue = nextRun.catch(() => {});
  return nextRun;
}

function buildSafeNavigationUrl(data) {
  const origin =
    self.location && self.location.origin ? self.location.origin : "";
  const corridorId =
    data && VALID_CORRIDORS.has(data.corridorId) ? data.corridorId : null;
  if (!corridorId) {
    return `${origin}/?fromNotification=1`;
  }
  return `${origin}/?corridorId=${encodeURIComponent(corridorId)}&fromNotification=1`;
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function") {
  self.addEventListener("install", (event) => {
    event.waitUntil(
      (async () => {
        if (typeof caches !== "undefined") {
          try {
            const cache = await caches.open(SW_CACHE_VERSION);
            await Promise.all(
              SHELL_ASSETS.map((url) =>
                cache.add(url).catch(() => null)
              )
            );
          } catch {
            // Ignore cache pre-population errors offline
          }
        }
        if (typeof self.skipWaiting === "function") {
          await self.skipWaiting();
        }
      })()
    );
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      (async () => {
        if (typeof caches !== "undefined") {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter(
                (key) =>
                  key.startsWith(SW_CACHE_PREFIX) && key !== SW_CACHE_VERSION
              )
              .map((key) => caches.delete(key))
          );
        }
        if (self.clients && typeof self.clients.claim === "function") {
          await self.clients.claim();
        }
      })()
    );
  });

  self.addEventListener("fetch", (event) => {
    const req = event.request;
    if (!req || req.method !== "GET") return;
    let url;
    try {
      url = new URL(req.url);
    } catch {
      return;
    }
    if (self.location && url.origin !== self.location.origin) return;
    if (isNoCachePath(url.pathname)) return;

    if (req.mode === "navigate") {
      event.respondWith(
        fetch(req).catch(async () => {
          if (typeof caches === "undefined") throw new Error("Offline");
          const cached = await caches.match("/index.html");
          if (cached) return cached;
          throw new Error("Offline");
        })
      );
      return;
    }

    if (
      url.pathname.startsWith("/assets/") ||
      url.pathname.startsWith("/icons/") ||
      url.pathname === "/manifest.webmanifest" ||
      url.pathname === "/favicon.svg"
    ) {
      event.respondWith(
        (async () => {
          if (typeof caches !== "undefined") {
            const cached = await caches.match(req);
            if (cached) return cached;
          }
          const resp = await fetch(req);
          if (resp && resp.ok && typeof caches !== "undefined") {
            const cache = await caches.open(SW_CACHE_VERSION);
            cache.put(req, resp.clone()).catch(() => {});
          }
          return resp;
        })()
      );
    }
  });

  self.addEventListener("push", (event) => {
    const rawText = event && event.data ? event.data.text() : "";
    event.waitUntil(processPushPayload(rawText, Date.now()));
  });

  self.addEventListener("notificationclick", (event) => {
    const notif = event.notification;
    if (notif && typeof notif.close === "function") {
      notif.close();
    }
    const targetUrl = buildSafeNavigationUrl(notif ? notif.data : null);

    event.waitUntil(
      (async () => {
        if (!self.clients || typeof self.clients.matchAll !== "function") return;
        const clientList = await self.clients.matchAll({
          type: "window",
          includeUncontrolled: true,
        });
        for (const client of clientList) {
          if (client.url && self.location && client.url.startsWith(self.location.origin)) {
            if (typeof client.focus === "function") {
              await client.focus();
            }
            if (typeof client.postMessage === "function") {
              client.postMessage({
                type: "ZEROVIS_NOTIFICATION_CLICKED",
                corridorId:
                  notif && notif.data && VALID_CORRIDORS.has(notif.data.corridorId)
                    ? notif.data.corridorId
                    : null,
                eventId: notif && notif.data ? notif.data.eventId || null : null,
              });
            }
            return;
          }
        }
        if (typeof self.clients.openWindow === "function") {
          await self.clients.openWindow(targetUrl);
        }
      })()
    );
  });

  self.addEventListener("message", (event) => {
    const msg = event && event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "ZEROVIS_SKIP_WAITING" && typeof self.skipWaiting === "function") {
      self.skipWaiting();
    }
  });
}

if (typeof globalThis !== "undefined") {
  globalThis.__ZEROVIS_SW_INTERNALS__ = {
    SW_CACHE_VERSION,
    NO_CACHE_API_PREFIXES,
    isNoCachePath,
    validatePushPayload,
    isOutOfOrderEvent,
    processPushPayload,
    buildSafeNavigationUrl,
  };
}
