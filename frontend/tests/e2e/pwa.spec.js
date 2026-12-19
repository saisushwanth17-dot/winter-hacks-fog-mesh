import { expect, test } from "@playwright/test";
import {
  attachBackendRoutes,
  startNotificationLoopback,
} from "./helpers/backendBridge.js";

test.describe("PWA Manifest, Icons, Service Worker & Offline Shell", () => {
  test("loads valid manifest, icons with exact dimensions, registers/activates sw.js, and works offline without caching API data", async ({
    browser,
  }) => {
    const notifServer = await startNotificationLoopback({ enabled: false });
    const context = await browser.newContext();
    const page = await context.newPage();
    await attachBackendRoutes(page, { notifBaseUrl: notifServer.baseUrl });

    try {
      // 1. Validate manifest.webmanifest
      const manifestResp = await page.request.get("/manifest.webmanifest");
      expect(manifestResp.status()).toBe(200);
      const manifest = await manifestResp.json();
      expect(manifest.name).toContain("ZeroVis");
      expect(manifest.display).toBe("standalone");
      expect(manifest.scope).toBe("/");
      expect(manifest.start_url).toBe("/");
      expect(Array.isArray(manifest.icons)).toBe(true);
      expect(manifest.icons.length).toBeGreaterThanOrEqual(3);

      // 2. Validate PNG icon downloads & pixel dimensions in real browser
      await page.goto("/", { waitUntil: "networkidle" });
      const iconDims = await page.evaluate(async () => {
        const urls = [
          "/icons/icon-192.png",
          "/icons/icon-512.png",
          "/icons/icon-maskable-512.png",
          "/icons/apple-touch-icon.png",
        ];
        return Promise.all(
          urls.map(
            (src) =>
              new Promise((resolve, reject) => {
                const img = new Image();
                img.onload = () =>
                  resolve({ src, w: img.naturalWidth, h: img.naturalHeight });
                img.onerror = () => reject(new Error(`Failed to load ${src}`));
                img.src = src;
              })
          )
        );
      });
      expect(iconDims).toEqual([
        { src: "/icons/icon-192.png", w: 192, h: 192 },
        { src: "/icons/icon-512.png", w: 512, h: 512 },
        { src: "/icons/icon-maskable-512.png", w: 512, h: 512 },
        { src: "/icons/apple-touch-icon.png", w: 180, h: 180 },
      ]);

      // 3. Verify sw.js registers, activates, and controls after reload
      const swState = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.ready;
        return {
          scope: reg.scope,
          activeScript: reg.active ? reg.active.scriptURL : null,
          controlled: Boolean(navigator.serviceWorker.controller),
        };
      });
      expect(swState.activeScript).toContain("/sw.js");

      await page.reload({ waitUntil: "networkidle" });
      const controllerUrl = await page.evaluate(
        () => navigator.serviceWorker.controller?.scriptURL || null
      );
      expect(controllerUrl).toContain("/sw.js");

      // Trigger explicit asset fetch + config fetch so Cache Storage populates shell only
      const cachedUrls = await page.evaluate(async () => {
        const keys = await caches.keys();
        const cache = await caches.open("zerovis-shell-v1");
        const reqs = await cache.keys();
        return { keys, urls: reqs.map((r) => new URL(r.url).pathname) };
      });
      expect(cachedUrls.keys).toContain("zerovis-shell-v1");
      expect(cachedUrls.urls).toContain("/index.html");
      expect(
        cachedUrls.urls.some(
          (u) =>
            u.startsWith("/notifications") ||
            u.startsWith("/telemetry") ||
            u.startsWith("/corridor")
        )
      ).toBe(false);

      // 4. Switch browser offline and confirm app shell reloads cleanly via sw.js
      await context.setOffline(true);
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "Proactive Hazard Notifications" })
      ).toBeVisible();
    } finally {
      await context.close();
      await notifServer.close();
    }
  });
});
