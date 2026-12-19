import { expect, test } from "@playwright/test";
import {
  attachBackendRoutes,
  buildNotificationPayload,
  startNotificationLoopback,
} from "./helpers/backendBridge.js";

test.describe("Notification History, Multilingual Payloads & IndexedDB Persistence", () => {
  test("displays English and Hindi simulation payloads from dispatcher templates cleanly without secrets and clears on demand", async ({
    browser,
  }) => {
    const notifServer = await startNotificationLoopback({ enabled: false });
    const context = await browser.newContext();
    const page = await context.newPage();
    await attachBackendRoutes(page, { notifBaseUrl: notifServer.baseUrl });

    try {
      const nowMs = Date.now();
      const enPayload = buildNotificationPayload(
        {
          corridorId: "yamuna-expressway",
          geohash: "ttp0sb",
          newState: "PATCHY_FOG",
          transitionVersion: 1,
          resetGeneration: 0,
          eventId: "yamuna-expressway#ttp0sb#v2#g0#PATCHY_FOG",
          occurredAtMs: nowMs,
          expiresAtMs: nowMs + 180_000,
        },
        "en-IN"
      ).payload;

      const hiPayload = buildNotificationPayload(
        {
          corridorId: "yamuna-expressway",
          geohash: "ttp0sb",
          newState: "PILEUP_RISK",
          transitionVersion: 2,
          resetGeneration: 0,
          eventId: "yamuna-expressway#ttp0sb#v3#g0#PILEUP_RISK",
          occurredAtMs: nowMs + 5000,
          expiresAtMs: nowMs + 185_000,
        },
        "hi-IN"
      ).payload;

      await page.goto("/", { waitUntil: "networkidle" });

      // Persist both authentic payloads into zerovis-notifications-db (v2) as received from SW
      const idbDump = await page.evaluate(
        async ({ enP, hiP }) => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open("zerovis-notifications-db", 2);
            req.onupgradeneeded = () => {
              const res = req.result;
              if (!res.objectStoreNames.contains("history")) {
                res.createObjectStore("history", { keyPath: "eventId" });
              }
              if (!res.objectStoreNames.contains("segmentOrder")) {
                res.createObjectStore("segmentOrder", { keyPath: "segmentKey" });
              }
              if (!res.objectStoreNames.contains("seenEvents")) {
                res.createObjectStore("seenEvents", { keyPath: "eventId" });
              }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          await new Promise((resolve, reject) => {
            const tx = db.transaction(["history"], "readwrite");
            const s = tx.objectStore("history");
            s.put({ ...enP, receivedAtMs: enP.occurredAtMs + 50, historical: true });
            s.put({ ...hiP, receivedAtMs: hiP.occurredAtMs + 50, historical: true });
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
          const rows = await new Promise((resolve, reject) => {
            const tx = db.transaction(["history"], "readonly");
            const req = tx.objectStore("history").getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          db.close();
          return rows;
        },
        { enP: enPayload, hiP: hiPayload }
      );

      const serializedDump = JSON.stringify(idbDump);
      expect(serializedDump).not.toContain("managementToken");
      expect(serializedDump).not.toContain("fcm.googleapis.com");
      expect(serializedDump).not.toContain("PRIVATE KEY");

      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByText("ZeroVis Simulation Advisory")).toBeVisible();
      await expect(page.getByText("ZeroVis सिमुलेशन अलर्ट")).toBeVisible();
      await expect(page.getByText(/Historical Simulation Record/).first()).toBeVisible();

      await page.getByRole("button", { name: "Clear History" }).click();
      await expect(
        page.getByText(/No simulation push notifications have been received/)
      ).toBeVisible();
    } finally {
      await context.close();
      await notifServer.close();
    }
  });
});
