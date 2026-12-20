import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

function createMockIndexedDb() {
  const stores = {
    history: new Map(),
    segmentOrder: new Map(),
    seenEvents: new Map(),
  };

  function makeReq(executor) {
    const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      try {
        executor(req);
        if (req.onsuccess) req.onsuccess({ target: req });
      } catch (e) {
        req.error = e;
        if (req.onerror) req.onerror({ target: req });
      }
    });
    return req;
  }

  return {
    stores,
    open: () => {
      const db = {
        close: () => {},
        objectStoreNames: { contains: () => true },
        createObjectStore: () => {},
        transaction: () => {
          const tx = { _oncomplete: null, onerror: null, error: null, abort: () => {} };
          return {
            ...tx,
            set oncomplete(fn) {
              tx._oncomplete = fn;
              setTimeout(() => fn && fn(), 0);
            },
            get oncomplete() {
              return tx._oncomplete;
            },
            objectStore: (name) => ({
              get: (key) => makeReq((r) => { r.result = stores[name].get(key) || null; }),
              getAll: () => makeReq((r) => { r.result = Array.from(stores[name].values()); }),
              put: (val) => {
                const kp = name === "segmentOrder" ? val.segmentKey : val.eventId;
                stores[name].set(kp, val);
                return makeReq((r) => { r.result = kp; });
              },
              delete: (key) => {
                stores[name].delete(key);
                return makeReq((r) => { r.result = undefined; });
              },
            }),
          };
        },
      };
      return makeReq((r) => { r.result = db; });
    },
  };
}

function loadServiceWorkerSandbox() {
  const swPath = path.resolve(process.cwd(), "public/sw.js");
  const code = fs.readFileSync(swPath, "utf8");
  const listeners = new Map();
  const mockIdb = createMockIndexedDb();
  const deletedCaches = [];
  const cacheStorage = new Map([
    ["zerovis-shell-v0", {}],
    ["unrelated-cache", {}],
  ]);

  const showNotification = vi.fn(async () => {});
  const clientFocus = vi.fn(async () => {});
  const clientPostMessage = vi.fn();
  const openWindow = vi.fn(async () => {});

  const selfMock = {
    location: { origin: "https://zerovis.example.com" },
    registration: { showNotification },
    clients: {
      claim: vi.fn(async () => {}),
      matchAll: vi.fn(async () => [
        {
          url: "https://zerovis.example.com/",
          focus: clientFocus,
          postMessage: clientPostMessage,
        },
      ]),
      openWindow,
    },
    skipWaiting: vi.fn(async () => {}),
    addEventListener: (name, fn) => listeners.set(name, fn),
  };

  const context = vm.createContext({
    self: selfMock,
    indexedDB: mockIdb,
    caches: {
      open: async () => ({ add: async () => {}, put: async () => {} }),
      match: async () => null,
      keys: async () => Array.from(cacheStorage.keys()),
      delete: async (k) => {
        deletedCaches.push(k);
        return cacheStorage.delete(k);
      },
    },
    URL,
    Date,
    Set,
    Promise,
    JSON,
    Number,
    String,
    Array,
    Math,
    encodeURIComponent,
    globalThis: {},
  });
  vm.runInContext(code, context);

  return {
    internals: context.globalThis.__ZEROVIS_SW_INTERNALS__,
    listeners,
    mockIdb,
    deletedCaches,
    cacheStorage,
    showNotification,
    clientFocus,
    clientPostMessage,
    openWindow,
    selfMock,
  };
}

describe("public/sw.js lifecycle, validation, ordering, click & caching rules", () => {
  it("never caches telemetry, corridor, voice, or notification API routes", () => {
    const sw = loadServiceWorkerSandbox();
    expect(sw.internals.isNoCachePath("/telemetry")).toBe(true);
    expect(sw.internals.isNoCachePath("/corridor/yamuna-expressway/state")).toBe(true);
    expect(sw.internals.isNoCachePath("/voice/alert")).toBe(true);
    expect(sw.internals.isNoCachePath("/notifications/subscriptions")).toBe(true);
    expect(sw.internals.isNoCachePath("/icons/icon-192.png")).toBe(false);
  });

  it("validates payloads, suppresses duplicates/expired/out-of-order alerts, and records history", async () => {
    const sw = loadServiceWorkerSandbox();
    const baseMs = 1_766_025_600_000;

    // Invalid JSON
    const badJson = await sw.internals.processPushPayload("{not-json", baseMs);
    expect(badJson.reason).toBe("INVALID_JSON");

    // Missing simulation flag
    const noSim = await sw.internals.processPushPayload(
      JSON.stringify({
        schemaVersion: "1.0",
        eventId: "e0",
        title: "t",
        body: "b",
        corridorId: "yamuna-expressway",
        severity: "PATCHY_FOG",
        language: "en-IN",
        occurredAtMs: baseMs,
        expiresAtMs: baseMs + 180_000,
        simulation: false,
      }),
      baseMs
    );
    expect(noSim.reason).toBe("MISSING_SIMULATION_FLAG");

    // Expired event
    const expired = await sw.internals.processPushPayload(
      JSON.stringify({
        schemaVersion: "1.0",
        eventId: "yamuna-expressway#ttp0sb#v2#g0#PATCHY_FOG",
        title: "ZeroVis Simulation Advisory",
        body: "Simulated patchy fog.",
        corridorId: "yamuna-expressway",
        geohash: "ttp0sb",
        severity: "PATCHY_FOG",
        language: "en-IN",
        occurredAtMs: baseMs,
        expiresAtMs: baseMs + 180_000,
        simulation: true,
      }),
      baseMs + 200_000
    );
    expect(expired.reason).toBe("EXPIRED");
    expect(sw.showNotification).not.toHaveBeenCalled();

    // Valid PILEUP_RISK (transitionVersion=3, resetGeneration=1)
    const pileupPayload = {
      schemaVersion: "1.0",
      eventId: "yamuna-expressway#ttp0sb#v4#g1#PILEUP_RISK",
      title: "ZeroVis Simulation Alert",
      body: "Simulated dense fog.",
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      transitionVersion: 3,
      resetGeneration: 1,
      severity: "PILEUP_RISK",
      language: "en-IN",
      occurredAtMs: baseMs + 5000,
      expiresAtMs: baseMs + 185_000,
      tag: "zerovis-yamuna-expressway-ttp0sb",
      simulation: true,
    };
    const displayed = await sw.internals.processPushPayload(
      JSON.stringify(pileupPayload),
      baseMs + 6000
    );
    expect(displayed.status).toBe("DISPLAYED");
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
    expect(sw.mockIdb.stores.history.size).toBe(1);

    // Duplicate replay -> dropped
    const dup = await sw.internals.processPushPayload(
      JSON.stringify(pileupPayload),
      baseMs + 7000
    );
    expect(dup.reason).toBe("DUPLICATE");

    // Out-of-order delayed PATCHY_FOG (transitionVersion=2, resetGeneration=1) -> dropped
    const outOfOrder = await sw.internals.processPushPayload(
      JSON.stringify({
        ...pileupPayload,
        eventId: "yamuna-expressway#ttp0sb#v2#g1#PATCHY_FOG",
        severity: "PATCHY_FOG",
        transitionVersion: 2,
      }),
      baseMs + 8000
    );
    expect(outOfOrder.reason).toBe("OUT_OF_ORDER");
    expect(sw.showNotification).toHaveBeenCalledTimes(1);
  });

  it("handles notificationclick safely with same-origin navigation and cleans only old zerovis caches", async () => {
    const sw = loadServiceWorkerSandbox();
    expect(
      sw.internals.buildSafeNavigationUrl({
        corridorId: "https://evil.example.com",
      })
    ).toBe("https://zerovis.example.com/?fromNotification=1");
    expect(
      sw.internals.buildSafeNavigationUrl({ corridorId: "yamuna-expressway" })
    ).toBe("https://zerovis.example.com/?corridorId=yamuna-expressway&fromNotification=1");

    // Click with existing window focuses + posts message
    let clickPromise;
    sw.listeners.get("notificationclick")({
      notification: {
        close: vi.fn(),
        data: { corridorId: "yamuna-expressway", eventId: "evt-1" },
      },
      waitUntil: (p) => {
        clickPromise = p;
      },
    });
    await clickPromise;
    expect(sw.clientFocus).toHaveBeenCalledTimes(1);
    expect(sw.clientPostMessage).toHaveBeenCalledWith({
      type: "ZEROVIS_NOTIFICATION_CLICKED",
      corridorId: "yamuna-expressway",
      eventId: "evt-1",
    });

    // Activate removes zerovis-shell-v0 while preserving unrelated-cache
    let activatePromise;
    sw.listeners.get("activate")({
      waitUntil: (p) => {
        activatePromise = p;
      },
    });
    await activatePromise;
    expect(sw.deletedCaches).toEqual(["zerovis-shell-v0"]);
    expect(sw.cacheStorage.has("unrelated-cache")).toBe(true);
  });

  it("serializes concurrent push events atomically and deduplicates after 25-record history eviction", async () => {
    const sw = loadServiceWorkerSandbox();
    const baseMs = 1_766_025_600_000;
    const makeEvt = (id, tv, gh = "ttp0sb") =>
      JSON.stringify({
        schemaVersion: "1.0",
        eventId: id,
        title: "ZeroVis Simulation Alert",
        body: "Simulated hazard.",
        corridorId: "yamuna-expressway",
        geohash: gh,
        transitionVersion: tv,
        resetGeneration: 0,
        severity: "PILEUP_RISK",
        language: "en-IN",
        occurredAtMs: baseMs + tv * 1000,
        expiresAtMs: baseMs + 180_000,
        simulation: true,
      });

    // Two identical simultaneous pushes -> only 1 displays
    const [r1, r2] = await Promise.all([
      sw.internals.processPushPayload(makeEvt("evt-race-1", 2), baseMs + 2000),
      sw.internals.processPushPayload(makeEvt("evt-race-1", 2), baseMs + 2000),
    ]);
    expect([r1.status, r2.status].sort()).toEqual(["DISPLAYED", "DROPPED"]);
    expect(sw.showNotification).toHaveBeenCalledTimes(1);

    // Push 26 additional distinct events on unique geohashes so evt-race-1 is evicted from 25-item history
    for (let i = 1; i <= 26; i += 1) {
      const gh = `gh00${String(i).padStart(2, "a")}`.slice(0, 6);
      const res = await sw.internals.processPushPayload(
        makeEvt(`evt-bulk-${i}`, i + 10, gh),
        baseMs + 5000 + i * 100
      );
      expect(res.status).toBe("DISPLAYED");
    }
    expect(sw.mockIdb.stores.history.size).toBe(25);
    expect(sw.mockIdb.stores.history.has("evt-race-1")).toBe(false);

    // Replaying evicted evt-race-1 MUST STILL be suppressed via seenEvents!
    const replayAfterEviction = await sw.internals.processPushPayload(
      makeEvt("evt-race-1", 2),
      baseMs + 9000
    );
    expect(replayAfterEviction).toEqual({ status: "DROPPED", reason: "DUPLICATE" });
  });
});
