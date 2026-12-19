import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  attachBackendRoutes,
  startFastApiLoopback,
  startNotificationLoopback,
} from "./helpers/backendBridge.js";

const SCREENSHOT_DIR = path.resolve(
  "C:/Users/Kesanadhini/.gemini/antigravity/brain/0cd0730e-a695-4c7d-abb8-0e882c296365/scratch/screenshots"
);

const VIEWPORTS = [
  { name: "desktop-1440x900", width: 1440, height: 900 },
  { name: "laptop-1366x768", width: 1366, height: 768 },
  { name: "tablet-768x1024", width: 768, height: 1024 },
  { name: "mobile-390x844", width: 390, height: 844 },
  { name: "small-mobile-360x800", width: 360, height: 800 },
];

test.describe("Existing Simulator Regression, Responsive Layout & Accessibility", () => {
  test("drives existing telemetry scenarios against local FastAPI and checks 5 responsive viewports with zero horizontal overflow", async ({
    browser,
  }) => {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    const notifServer = await startNotificationLoopback({ enabled: false });
    const fastApi = await startFastApiLoopback();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await attachBackendRoutes(page, {
      notifBaseUrl: notifServer.baseUrl,
      apiBaseUrl: fastApi.baseUrl,
    });

    try {
      await page.goto("/", { waitUntil: "networkidle" });

      // 1. Existing Simulator scenarios operate cleanly with live local FastAPI backend
      await expect(page.getByText(/LOCAL API|LIVE AWS/)).toBeVisible();

      await page.getByRole("button", { name: /\[01\] SINGLE PARKED CAR/ }).click();
      await expect(page.getByText(/FALSE POSITIVE SUPPRESSED/)).toBeVisible();

      await page.getByRole("button", { name: /\[02\] BLACK-FOG CONVOY/ }).click();
      await expect(page.getByText(/PILE-UP RISK|PILEUP_RISK/).first()).toBeVisible();

      await page.getByRole("button", { name: /\[03\] RESET CORRIDOR/ }).click();
      await expect(page.getByText(/NOMINAL|Reset Protected/).first()).toBeVisible();

      // 2. Keyboard navigation & accessible form labels check
      await expect(page.getByLabel("Expressway Corridor")).toBeVisible();
      await expect(page.getByLabel("Alert Language")).toBeVisible();
      await expect(page.getByLabel("Alert Threshold")).toBeVisible();
      await page.getByLabel("Expressway Corridor").focus();
      const focusedId = await page.evaluate(() => document.activeElement?.id);
      expect(focusedId).toBe("notif-corridor-select");

      // 3. Responsive check across all 5 viewports with actual screenshot captures
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const layout = await page.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
        }));
        expect(layout.scrollW).toBeLessThanOrEqual(layout.clientW + 2);
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, `${vp.name}.png`),
          fullPage: false,
        });
      }
    } finally {
      await context.close();
      await notifServer.close();
      fastApi.close();
    }
  });
});
