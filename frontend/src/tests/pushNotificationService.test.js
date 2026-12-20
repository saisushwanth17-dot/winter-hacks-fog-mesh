import { describe, expect, it, vi } from "vitest";
import {
  NOTIFICATION_STATES,
  detectNotificationCapabilities,
  disableNotifications,
  enableLocalNotifications,
  enableNotifications,
  reconcileNotificationState,
  recoverNotificationSubscription,
  sendLocalTestNotification,
  triggerLocalDemoNotification,
  updateNotificationPreferences,
  urlBase64ToUint8Array,
} from "../services/pushNotificationService";
import {
  appendLocalHistoryRecord,
  clearNotificationHistory,
  readNotificationHistory,
  readSubscriptionMeta,
  writeSubscriptionMeta,
} from "../services/notificationStorage";

function makeVapidPubKey() {
  const bytes = new Uint8Array(65);
  bytes[0] = 0x04;
  for (let i = 1; i < 65; i += 1) bytes[i] = i;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeMockBrowserEnv({
  secure = true,
  sw = true,
  push = true,
  notif = true,
  permission = "default",
  ios = false,
  standalone = false,
  online = true,
  browserSub = null,
} = {}) {
  const reg = {
    scope: "/",
    pushManager: push
      ? {
          getSubscription: vi.fn(async () => browserSub),
          subscribe: vi.fn(async () => ({
            endpoint: "https://fcm.googleapis.com/fcm/send/mock-browser-sub",
            toJSON: () => ({
              endpoint: "https://fcm.googleapis.com/fcm/send/mock-browser-sub",
              keys: { p256dh: makeVapidPubKey(), auth: "AAAAAAAAAAAAAAAAAAAAAA" },
            }),
            unsubscribe: vi.fn(async () => true),
          })),
        }
      : undefined,
    showNotification: vi.fn(async () => {}),
  };

  return {
    windowObj: {
      isSecureContext: secure,
      location: { hostname: secure ? "example.com" : "example.com" },
      matchMedia: () => ({ matches: standalone }),
      ...(push ? { PushManager: function PushManager() {} } : {}),
    },
    navigatorObj: {
      userAgent: ios ? "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)" : "Mozilla/5.0 Chrome/130",
      onLine: online,
      standalone,
      ...(sw
        ? {
            serviceWorker: {
              getRegistration: vi.fn(async () => reg),
              register: vi.fn(async () => reg),
            },
          }
        : {}),
    },
    NotificationObj: notif
      ? {
          permission,
          requestPermission: vi.fn(async () =>
            permission === "default" ? "granted" : permission
          ),
        }
      : null,
    swResult: {
      supported: sw,
      secureContext: secure,
      registered: sw,
      registration: reg,
    },
    reg,
  };
}

describe("pushNotificationService capability, lifecycle, and security", () => {
  it("detects browser compatibility states accurately", () => {
    expect(
      detectNotificationCapabilities(makeMockBrowserEnv({ secure: false })).status
    ).toBe(NOTIFICATION_STATES.INSECURE_CONTEXT);

    expect(
      detectNotificationCapabilities(makeMockBrowserEnv({ push: false })).status
    ).toBe(NOTIFICATION_STATES.UNSUPPORTED_BROWSER);

    expect(
      detectNotificationCapabilities(makeMockBrowserEnv({ ios: true, standalone: false })).status
    ).toBe(NOTIFICATION_STATES.INSTALLATION_REQUIRED);

    expect(
      detectNotificationCapabilities(makeMockBrowserEnv({ ios: true, standalone: true })).status
    ).toBe(NOTIFICATION_STATES.SUPPORTED);

    expect(
      detectNotificationCapabilities(makeMockBrowserEnv({ permission: "denied" })).status
    ).toBe(NOTIFICATION_STATES.PERMISSION_DENIED);
  });

  it("validates VAPID public key byte length before subscription", () => {
    const valid = makeVapidPubKey();
    expect(urlBase64ToUint8Array(valid).length).toBe(65);
    expect(() => urlBase64ToUint8Array("dG9vLXNob3J0")).toThrow(/65 bytes/);
  });

  it("completes enable, preference update/renewal, reconciliation, recovery, and disable", async () => {
    const storage = makeMemoryStorage();
    const pubKey = makeVapidPubKey();
    const env = makeMockBrowserEnv({ permission: "default" });

    let activeBrowserSub = null;
    env.reg.pushManager.getSubscription = vi.fn(async () => activeBrowserSub);
    env.reg.pushManager.subscribe = vi.fn(async () => {
      activeBrowserSub = {
        endpoint: "https://fcm.googleapis.com/fcm/send/sub-1",
        toJSON: () => ({
          endpoint: "https://fcm.googleapis.com/fcm/send/sub-1",
          keys: { p256dh: pubKey, auth: "AAAAAAAAAAAAAAAAAAAAAA" },
        }),
        unsubscribe: vi.fn(async () => {
          activeBrowserSub = null;
          return true;
        }),
      };
      return activeBrowserSub;
    });

    const api = {
      getNotificationConfig: vi.fn(async () => ({
        enabled: true,
        vapidPublicKey: pubKey,
      })),
      createSubscription: vi.fn(async (body) => ({
        subscriptionId: "a".repeat(32),
        managementToken: "secret-mgmt-token-1",
        corridorId: body.corridorId,
        language: body.language,
        minSeverity: body.minSeverity,
        enabled: true,
        revision: 1,
        expiresAtMs: 1_800_000_000_000,
      })),
      getSubscription: vi.fn(async () => ({
        subscriptionId: "a".repeat(32),
        corridorId: "yamuna-expressway",
        language: "en-IN",
        minSeverity: "PATCHY_FOG",
        enabled: true,
        revision: 1,
        expiresAtMs: 1_800_000_000_000,
      })),
      updateSubscription: vi.fn(async (_id, _tok, updates) => ({
        subscriptionId: "a".repeat(32),
        corridorId: updates.corridorId || "nh-44",
        language: updates.language || "hi-IN",
        minSeverity: updates.minSeverity || "PILEUP_RISK",
        enabled: true,
        revision: 2,
        expiresAtMs: 1_800_500_000_000,
      })),
      deleteSubscription: vi.fn(async () => ({ deleted: true })),
    };

    // Enable (requests permission only on explicit call)
    const saved = await enableNotifications(
      { corridorId: "yamuna-expressway", language: "en-IN", vapidPublicKey: pubKey },
      { ...env, api, storage }
    );
    expect(env.NotificationObj.requestPermission).toHaveBeenCalledTimes(1);
    expect(saved.subscriptionId).toBe("a".repeat(32));

    // Update preferences + renew
    const updated = await updateNotificationPreferences(
      { corridorId: "nh-44", language: "hi-IN" },
      { api, storage }
    );
    expect(updated.revision).toBe(2);
    expect(updated.language).toBe("hi-IN");

    // Reconciliation detects nearing expiry (<24h) and renews automatically
    const nearExpiryMs = updated.expiresAtMs - 1000;
    const rec = await reconcileNotificationState({
      ...env,
      api,
      storage,
      nowMs: nearExpiryMs,
    });
    expect(rec.status).toBe(NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE);
    expect(api.updateSubscription).toHaveBeenCalledWith(
      "a".repeat(32),
      "secret-mgmt-token-1",
      { renew: true }
    );

    // Lost management token with active browser sub -> SUBSCRIPTION_RECOVERY_REQUIRED (never takes over)
    storage.removeItem("zerovis.notification.subscription.v1");
    const recLost = await reconcileNotificationState({ ...env, api, storage });
    expect(recLost.status).toBe(NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED);

    // Recovery unsubscribes stale browser sub and re-registers cleanly
    const recovered = await recoverNotificationSubscription(
      { corridorId: "yamuna-expressway", language: "en-IN", vapidPublicKey: pubKey },
      { ...env, api, storage }
    );
    expect(recovered.subscriptionId).toBe("a".repeat(32));

    // Unsubscribe cleans up browser + backend without deleting history
    const dis = await disableNotifications({ ...env, api, storage });
    expect(dis.unsubscribedBrowser).toBe(true);
    expect(dis.backendDeleted).toBe(true);
    expect(readSubscriptionMeta(storage)).toBeNull();
  });

  it("cleans up browser subscription if backend registration fails and tracks partial unsubscribe offline", async () => {
    const storage = makeMemoryStorage();
    const pubKey = makeVapidPubKey();
    const env = makeMockBrowserEnv({ permission: "granted" });
    const unsubSpy = vi.fn(async () => true);
    env.reg.pushManager.subscribe = vi.fn(async () => ({
      endpoint: "https://fcm.googleapis.com/fcm/send/sub-fail",
      toJSON: () => ({
        endpoint: "https://fcm.googleapis.com/fcm/send/sub-fail",
        keys: { p256dh: pubKey, auth: "AAAAAAAAAAAAAAAAAAAAAA" },
      }),
      unsubscribe: unsubSpy,
    }));

    await expect(
      enableNotifications(
        { corridorId: "yamuna-expressway", language: "en-IN", vapidPublicKey: pubKey },
        {
          ...env,
          storage,
          api: {
            createSubscription: async () => {
              throw new Error("Backend 500");
            },
          },
        }
      )
    ).rejects.toThrow("Backend 500");
    expect(unsubSpy).toHaveBeenCalledTimes(1);

    // Partial unsubscribe failure marks pendingCleanup
    writeSubscriptionMeta(
      { subscriptionId: "b".repeat(32), managementToken: "tok", enabled: true },
      storage
    );
    const offlineDis = await disableNotifications({
      ...env,
      storage,
      api: {
        deleteSubscription: async () => {
          throw new Error("Offline");
        },
      },
    });
    expect(offlineDis.pendingCleanup).toBe(true);
    expect(readSubscriptionMeta(storage).pendingUnsubscribe).toBe(true);
  });

  it("enforces max 25 records in notification history without leaking management tokens", async () => {
    const storage = makeMemoryStorage();
    await clearNotificationHistory({ idbFactory: null, storage });
    for (let i = 1; i <= 30; i += 1) {
      await appendLocalHistoryRecord(
        {
          eventId: `yamuna-expressway#ttp0sb#v${i}#g0#PATCHY_FOG`,
          title: `Alert ${i}`,
          body: `Simulated body ${i}`,
          severity: "PATCHY_FOG",
          corridorId: "yamuna-expressway",
          language: "en-IN",
          occurredAtMs: 1_766_025_600_000 + i * 1000,
          receivedAtMs: 1_766_025_600_000 + i * 1000,
          simulation: true,
        },
        { idbFactory: null, storage }
      );
    }
    const list = await readNotificationHistory({ idbFactory: null, storage });
    expect(list.length).toBe(25);
    expect(list[0].eventId).toContain("#v30#");
    expect(JSON.stringify(list)).not.toContain("managementToken");

    await expect(
      triggerLocalDemoNotification({}, { isDev: false })
    ).rejects.toThrow(/disabled in production/);
  });

  it("reports HTTP 404 from /notifications/config as BACKEND_NOT_CONFIGURED while keeping local notifications usable", async () => {
    const storage = makeMemoryStorage();
    const env = makeMockBrowserEnv({ permission: "default" });
    const notFoundErr = new Error("Not Found");
    notFoundErr.status = 404;

    const rec = await reconcileNotificationState({
      ...env,
      storage,
      apiBaseUrl: "http://localhost:8000",
      api: {
        getNotificationConfig: vi.fn(async () => {
          throw notFoundErr;
        }),
      },
    });

    expect(rec.status).toBe(NOTIFICATION_STATES.BACKEND_NOT_CONFIGURED);
    expect(rec.remote.status).toBe(NOTIFICATION_STATES.BACKEND_NOT_CONFIGURED);
    expect(rec.remote.enabled).toBe(false);
    expect(rec.remote.message).toMatch(/HTTP 404/);
    expect(rec.remote.requirements.length).toBeGreaterThan(0);
    expect(rec.local.supported).toBe(true);
    expect(rec.local.permission).toBe("default");
    expect(rec.local.swRegistered).toBe(true);
  });

  it("supports local browser enable & test flows with SW and window Notification fallback", async () => {
    const storage = makeMemoryStorage();
    const envGranted = makeMockBrowserEnv({ permission: "default" });
    const enabled = await enableLocalNotifications({ ...envGranted });
    expect(envGranted.NotificationObj.requestPermission).toHaveBeenCalledTimes(1);
    expect(enabled.permission).toBe("granted");
    expect(enabled.deliveryMode).toBe("service-worker");

    // Denied permission throws clear error
    const envDenied = makeMockBrowserEnv({ permission: "denied" });
    await expect(enableLocalNotifications({ ...envDenied })).rejects.toThrow(/blocked/i);

    // Unsupported browser throws clear error
    const envUnsupported = makeMockBrowserEnv({ notif: false });
    await expect(enableLocalNotifications({ ...envUnsupported })).rejects.toThrow(/Notification API/i);

    // Insecure context throws clear error
    const envInsecure = makeMockBrowserEnv({ secure: false });
    await expect(enableLocalNotifications({ ...envInsecure })).rejects.toThrow(/HTTPS/i);

    // Test notification via Service Worker records history only after showNotification resolves
    const envTestSw = makeMockBrowserEnv({ permission: "granted" });
    const swSend = await sendLocalTestNotification(
      { corridorId: "yamuna-expressway", language: "en-IN", severity: "PATCHY_FOG" },
      { ...envTestSw, idbFactory: null, storage }
    );
    expect(swSend.deliveryMode).toBe("service-worker");
    expect(envTestSw.reg.showNotification).toHaveBeenCalledTimes(1);
    expect(swSend.history[0].title).toBe("ZeroVis Local Test Alert");

    // Fallback to window Notification constructor when SW registration fails
    const notifCtor = vi.fn();
    notifCtor.permission = "granted";
    notifCtor.requestPermission = vi.fn(async () => "granted");
    const envFallback = makeMockBrowserEnv({ permission: "granted", sw: false });
    const fallbackRes = await sendLocalTestNotification(
      { corridorId: "nh-44", language: "en-IN", severity: "PILEUP_RISK" },
      {
        ...envFallback,
        NotificationObj: notifCtor,
        swResult: {
          supported: true,
          secureContext: true,
          registered: false,
          reason: "REGISTRATION_FAILED",
          error: "SW blocked",
          registration: null,
        },
        idbFactory: null,
        storage,
      }
    );
    expect(fallbackRes.deliveryMode).toBe("window-notification");
    expect(fallbackRes.swWarning).toBe("SW blocked");
    expect(notifCtor).toHaveBeenCalledTimes(1);

    // Refuses to send or fabricate history if permission is not granted
    const historyBefore = await readNotificationHistory({ idbFactory: null, storage });
    const envNotGranted = makeMockBrowserEnv({ permission: "default" });
    await expect(
      sendLocalTestNotification(
        { corridorId: "nh-44" },
        { ...envNotGranted, idbFactory: null, storage }
      )
    ).rejects.toThrow(/permission has not been granted/i);
    const historyAfter = await readNotificationHistory({ idbFactory: null, storage });
    expect(historyAfter.length).toBe(historyBefore.length);
  });
});
