import { expect, test } from "@playwright/test";
import {
  attachBackendRoutes,
  startNotificationLoopback,
} from "./helpers/backendBridge.js";

test.describe("Notification Permissions & Feature Flag States", () => {
  test("never auto-prompts permission on load and respects backend disabled default", async ({
    browser,
  }) => {
    const notifServer = await startNotificationLoopback({ enabled: false });
    const context = await browser.newContext();
    await context.addInitScript(() => {
      window.__permCalls = 0;
      const orig = window.Notification?.requestPermission;
      if (window.Notification) {
        window.Notification.requestPermission = async () => {
          window.__permCalls += 1;
          return orig ? "default" : "denied";
        };
      }
    });
    const page = await context.newPage();
    await attachBackendRoutes(page, { notifBaseUrl: notifServer.baseUrl });

    try {
      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page.getByText("DISABLED ON SERVER")).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Enable Notifications" })
      ).toBeDisabled();
      expect(await page.evaluate(() => window.__permCalls)).toBe(0);
    } finally {
      await context.close();
      await notifServer.close();
    }
  });

  test("handles permission denial cleanly without repeated prompts", async ({
    browser,
  }) => {
    const notifServer = await startNotificationLoopback({ enabled: true });
    const context = await browser.newContext();
    await context.addInitScript(() => {
      Object.defineProperty(Notification, "permission", {
        configurable: true,
        get: () => "denied",
      });
      Notification.requestPermission = async () => {
        window.__deniedPromptCount = (window.__deniedPromptCount || 0) + 1;
        return "denied";
      };
    });
    const page = await context.newPage();
    await attachBackendRoutes(page, { notifBaseUrl: notifServer.baseUrl });

    try {
      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page.getByText("PERMISSION BLOCKED")).toBeVisible();
      await expect(page.getByText(/Site Settings/)).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Enable Notifications" })
      ).toBeDisabled();
      expect(await page.evaluate(() => window.__deniedPromptCount || 0)).toBe(0);
    } finally {
      await context.close();
      await notifServer.close();
    }
  });

  test("shows iOS Add to Home Screen guidance when non-standalone Safari UA is detected", async ({
    browser,
  }) => {
    const notifServer = await startNotificationLoopback({ enabled: true });
    const context = await browser.newContext({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
    });
    const page = await context.newPage();
    await attachBackendRoutes(page, { notifBaseUrl: notifServer.baseUrl });

    try {
      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page.getByText("INSTALL REQUIRED (iOS)")).toBeVisible();
      await expect(page.getByText(/Add to Home Screen/)).toBeVisible();
    } finally {
      await context.close();
      await notifServer.close();
    }
  });
});
