import crypto from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  attachBackendRoutes,
  startNotificationLoopback,
} from "./helpers/backendBridge.js";

function makeBrowserTestKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomBytes(8).toString("hex")}`,
    p256dh: ecdh
      .getPublicKey("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, ""),
    auth: crypto.randomBytes(16).toString("base64url"),
  };
}

test.describe("Notification Subscription Full Lifecycle (Browser + Local Dynamo Store)", () => {
  test("completes enable -> corridor/language update -> reload reconciliation -> lost token recovery -> disable", async ({
    browser,
  }) => {
    const notifServer = await startNotificationLoopback({ enabled: true });
    const mockSubKeys = makeBrowserTestKeys();
    const context = await browser.newContext();

    // Headless Chromium does not run a live FCM push registration service, so PushManager
    // returns an allowlisted synthetic P-256 PushSubscription while hitting the real SW & backend API.
    await context.addInitScript((subInit) => {
      Object.defineProperty(Notification, "permission", {
        configurable: true,
        get: () => window.__zwPerm || "default",
      });
      Notification.requestPermission = async () => {
        window.__zwPerm = "granted";
        return "granted";
      };

      const makeSubObj = () => {
        const seq = Number(localStorage.getItem("__zw_ep_seq") || "1");
        const ep = `${subInit.endpoint}-${seq}`;
        return {
          endpoint: ep,
          toJSON: () => ({
            endpoint: ep,
            keys: { p256dh: subInit.p256dh, auth: subInit.auth },
          }),
          unsubscribe: async () => {
            localStorage.removeItem("__zw_browser_sub_active");
            localStorage.setItem("__zw_ep_seq", String(seq + 1));
            return true;
          },
        };
      };

      const origGetReg = navigator.serviceWorker.getRegistration.bind(
        navigator.serviceWorker
      );
      const patchReg = (reg) => {
        if (!reg) return reg;
        Object.defineProperty(reg, "pushManager", {
          configurable: true,
          value: {
            getSubscription: async () =>
              localStorage.getItem("__zw_browser_sub_active") === "1"
                ? makeSubObj()
                : null,
            subscribe: async () => {
              localStorage.setItem("__zw_browser_sub_active", "1");
              return makeSubObj();
            },
          },
        });
        return reg;
      };

      navigator.serviceWorker.getRegistration = async (...args) =>
        patchReg(await origGetReg(...args));
      const origRegister = navigator.serviceWorker.register.bind(
        navigator.serviceWorker
      );
      navigator.serviceWorker.register = async (...args) =>
        patchReg(await origRegister(...args));
    }, mockSubKeys);

    const page = await context.newPage();
    await attachBackendRoutes(page, { notifBaseUrl: notifServer.baseUrl });

    try {
      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page.locator(".notif-badge")).toHaveText("STANDBY");

      // 1. Select NH-44 and Hindi, click Enable Notifications
      await page.getByLabel("Expressway Corridor").selectOption("nh-44");
      await page.getByLabel("Alert Language").selectOption("hi-IN");
      await page.getByRole("button", { name: "Enable Notifications" }).click();

      await expect(page.getByText("ACTIVE", { exact: true })).toBeVisible();
      const storedMeta = await page.evaluate(() =>
        JSON.parse(
          localStorage.getItem("zerovis.notification.subscription.v1") || "null"
        )
      );
      expect(storedMeta).toBeTruthy();
      expect(storedMeta.corridorId).toBe("nh-44");
      expect(storedMeta.language).toBe("hi-IN");
      expect(typeof storedMeta.managementToken).toBe("string");

      // 2. Update preferences to Pileup Only & Agra-Lucknow
      await page.getByLabel("Expressway Corridor").selectOption("agra-lucknow");
      await page.getByLabel("Alert Threshold").selectOption("PILEUP_RISK");
      await page.getByRole("button", { name: "Save Preferences & Renew" }).click();
      await expect(page.getByText(/7-day registration renewed/)).toBeVisible();

      // 3. Preserve permission & reload page -> confirms backend ownership via GET
      await page.addInitScript(() => {
        window.__zwPerm = "granted";
      });
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByText("ACTIVE", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Expressway Corridor")).toHaveValue(
        "agra-lucknow"
      );

      // 4. Simulate lost local managementToken while browser subscription remains -> RECOVERY NEEDED (no takeover)
      await page.evaluate(() => {
        localStorage.removeItem("zerovis.notification.subscription.v1");
      });
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByText("RECOVERY NEEDED")).toBeVisible();

      // Click Recover Notifications -> cleans stale sub & creates valid registration cleanly
      await page.getByRole("button", { name: "Recover Notifications" }).click();
      await expect(page.getByText("ACTIVE", { exact: true })).toBeVisible();

      // 5. Disable notifications -> unsubscribes browser & deletes backend record
      await page.getByRole("button", { name: "Disable Notifications" }).click();
      await expect(page.getByText(/Notifications disabled for this browser/)).toBeVisible();
      const postDisableMeta = await page.evaluate(() =>
        localStorage.getItem("zerovis.notification.subscription.v1")
      );
      expect(postDisableMeta).toBeNull();
    } finally {
      await context.close();
      await notifServer.close();
    }
  });
});
