/**
 * ZeroVis Browser Notification & Remote Web Push Service.
 * Separates:
 *   A. Local browser notifications (no backend or VAPID required)
 *   B. Remote Web Push subscriptions (requires backend API, VAPID keys & DynamoDB)
 */

import {
  NOTIFICATION_API_BASE_URL,
  createSubscription,
  deleteSubscription,
  getNotificationConfig,
  getSubscription,
  updateSubscription,
} from "./notificationApiClient";
import {
  appendLocalHistoryRecord,
  clearNotificationHistory,
  clearSubscriptionMeta,
  readNotificationHistory,
  readSubscriptionMeta,
  writeSubscriptionMeta,
} from "./notificationStorage";
import {
  isSecureContextForSw,
  registerZeroVisServiceWorker,
} from "./serviceWorkerRegistration";

export const SUPPORTED_CORRIDORS = [
  { id: "yamuna-expressway", label: "Yamuna Expressway (Greater Noida → Agra)" },
  { id: "agra-lucknow", label: "Agra-Lucknow Expressway" },
  { id: "nh-44", label: "NH-44 (Delhi → Panipat)" },
];

export const SUPPORTED_LANGUAGES = [
  { id: "en-IN", label: "English (India)" },
  { id: "hi-IN", label: "हिन्दी (Hindi)" },
];

export const SUPPORTED_SEVERITIES = [
  { id: "PATCHY_FOG", label: "Patchy Fog & Pileup Risk (All Alerts)" },
  { id: "PILEUP_RISK", label: "Pileup Risk Only (Critical)" },
];

export const RENEWAL_THRESHOLD_MS = 24 * 60 * 60 * 1000;

export const REMOTE_PUSH_REQUIREMENTS = Object.freeze([
  "Notification API endpoint serving GET /notifications/config and /notifications/subscriptions* (set VITE_NOTIFICATION_API_BASE_URL or deploy AWS API Gateway; the local FastAPI dev server does not include these Node.js Lambda routes).",
  "Server flag NOTIFICATIONS_ENABLED=true.",
  "65-byte base64url VAPID_PUBLIC_KEY served by /notifications/config, matching SSM VAPID_PRIVATE_KEY_PARAMETER and VAPID_SUBJECT on the dispatcher Lambda.",
  "Server-side PushSubscriptions and NotificationDeliveryRecords DynamoDB tables for subscription storage and delivery.",
]);

export const NOTIFICATION_STATES = Object.freeze({
  SUPPORTED: "SUPPORTED",
  UNSUPPORTED_BROWSER: "UNSUPPORTED_BROWSER",
  INSECURE_CONTEXT: "INSECURE_CONTEXT",
  INSTALLATION_REQUIRED: "INSTALLATION_REQUIRED",
  SERVICE_WORKER_UNAVAILABLE: "SERVICE_WORKER_UNAVAILABLE",
  PERMISSION_NOT_REQUESTED: "PERMISSION_NOT_REQUESTED",
  PERMISSION_GRANTED: "PERMISSION_GRANTED",
  PERMISSION_DENIED: "PERMISSION_DENIED",
  BACKEND_NOT_CONFIGURED: "BACKEND_NOT_CONFIGURED",
  BACKEND_DISABLED: "BACKEND_DISABLED",
  SUBSCRIPTION_ACTIVE: "SUBSCRIPTION_ACTIVE",
  SUBSCRIPTION_EXPIRED: "SUBSCRIPTION_EXPIRED",
  SUBSCRIPTION_RECOVERY_REQUIRED: "SUBSCRIPTION_RECOVERY_REQUIRED",
  OFFLINE: "OFFLINE",
  TEMPORARY_ERROR: "TEMPORARY_ERROR",
});

export function isIosDevice(nav = typeof navigator !== "undefined" ? navigator : null) {
  if (!nav) return false;
  const ua = String(nav.userAgent || "");
  const isAppleMobile = /iPhone|iPad|iPod/i.test(ua);
  const isIpadOs = nav.platform === "MacIntel" && Number(nav.maxTouchPoints || 0) > 1;
  return isAppleMobile || isIpadOs;
}

export function isStandalonePwa(
  win = typeof window !== "undefined" ? window : null,
  nav = typeof navigator !== "undefined" ? navigator : null
) {
  const mediaMatch = Boolean(
    win &&
      typeof win.matchMedia === "function" &&
      win.matchMedia("(display-mode: standalone)").matches
  );
  const iosStandalone = Boolean(nav && nav.standalone === true);
  return mediaMatch || iosStandalone;
}

export function urlBase64ToUint8Array(base64String) {
  if (typeof base64String !== "string" || !base64String.trim()) {
    throw new Error("Missing VAPID public key.");
  }
  const clean = base64String.trim();
  const padding = "=".repeat((4 - (clean.length % 4)) % 4);
  const base64 = (clean + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  if (output.length !== 65) {
    throw new Error("VAPID public key must decode to 65 bytes.");
  }
  return output;
}

export function arrayBufferToBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function serializePushSubscription(browserSub) {
  if (!browserSub) {
    throw new Error("Browser PushSubscription is required.");
  }
  const json = typeof browserSub.toJSON === "function" ? browserSub.toJSON() : null;
  const endpoint = (json && json.endpoint) || browserSub.endpoint;
  let p256dh = json && json.keys && json.keys.p256dh;
  let auth = json && json.keys && json.keys.auth;

  if ((!p256dh || !auth) && typeof browserSub.getKey === "function") {
    const pKey = browserSub.getKey("p256dh");
    const aKey = browserSub.getKey("auth");
    if (pKey) p256dh = arrayBufferToBase64Url(pKey);
    if (aKey) auth = arrayBufferToBase64Url(aKey);
  }

  if (!endpoint || !p256dh || !auth) {
    throw new Error("Browser returned an incomplete PushSubscription.");
  }

  return { endpoint, keys: { p256dh, auth } };
}

export function detectNotificationCapabilities(options = {}) {
  const win = options.windowObj ?? (typeof window !== "undefined" ? window : null);
  const nav = options.navigatorObj ?? (typeof navigator !== "undefined" ? navigator : null);
  const notifApi =
    options.NotificationObj ??
    (typeof Notification !== "undefined" ? Notification : null);

  const secureContext = isSecureContextForSw(win);
  const hasServiceWorker = Boolean(nav && "serviceWorker" in nav);
  const hasPushManager = Boolean(win && "PushManager" in win);
  const hasNotification = Boolean(notifApi);
  const permission = hasNotification ? notifApi.permission : "unsupported";
  const ios = isIosDevice(nav);
  const standalone = isStandalonePwa(win, nav);
  const online = nav && typeof nav.onLine === "boolean" ? nav.onLine : true;

  // A. Local browser notification capability (no backend or PushManager required)
  let localStatus = NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED;
  let localReason = "";
  if (!secureContext) {
    localStatus = NOTIFICATION_STATES.INSECURE_CONTEXT;
    localReason = "HTTPS (or localhost) is required for browser notifications.";
  } else if (!hasNotification) {
    localStatus = NOTIFICATION_STATES.UNSUPPORTED_BROWSER;
    localReason = "This browser does not expose the Notification API.";
  } else if (permission === "denied") {
    localStatus = NOTIFICATION_STATES.PERMISSION_DENIED;
    localReason = "Notifications are blocked in your browser site settings.";
  } else if (permission === "granted") {
    localStatus = NOTIFICATION_STATES.PERMISSION_GRANTED;
    localReason = "Browser permission granted for local alerts on this device.";
  } else {
    localStatus = NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED;
    localReason = "Permission not requested yet. Click Enable Notifications to allow local alerts.";
  }

  const localSupported = secureContext && hasNotification;

  // B. Remote Web Push capability (requires Service Worker + PushManager + HTTPS)
  let status = NOTIFICATION_STATES.SUPPORTED;
  let reason = "";

  if (!secureContext) {
    status = NOTIFICATION_STATES.INSECURE_CONTEXT;
    reason = "HTTPS (or localhost) is required for service workers and Web Push.";
  } else if (ios && !standalone) {
    status = NOTIFICATION_STATES.INSTALLATION_REQUIRED;
    reason = "On iOS, add ZeroVis to your Home Screen before enabling push alerts.";
  } else if (!hasServiceWorker || !hasPushManager || !hasNotification) {
    status = NOTIFICATION_STATES.UNSUPPORTED_BROWSER;
    reason = "This browser does not support Service Workers or Web Push.";
  } else if (permission === "denied") {
    status = NOTIFICATION_STATES.PERMISSION_DENIED;
    reason = "Notifications are blocked in your browser site settings.";
  } else if (!online) {
    status = NOTIFICATION_STATES.OFFLINE;
    reason = "Device is offline; remote push subscription changes require connectivity.";
  }

  return {
    secureContext,
    hasServiceWorker,
    hasPushManager,
    hasNotification,
    permission,
    ios,
    standalone,
    online,
    localSupported,
    localStatus,
    localReason,
    supported:
      secureContext && hasServiceWorker && hasPushManager && hasNotification && (!ios || standalone),
    status,
    reason,
  };
}

function buildLocalSummary(cap, swDiag) {
  let swStatusLabel = "Not supported in this browser";
  if (!cap.secureContext) {
    swStatusLabel = "Requires HTTPS or localhost";
  } else if (cap.hasServiceWorker) {
    if (swDiag?.registered) {
      swStatusLabel = `Registered (${swDiag.scope || "/"})`;
    } else if (swDiag?.reason === "DEV_HMR_PROTECTED") {
      swStatusLabel = "Not registered yet (registers on enable)";
    } else if (swDiag?.reason === "REGISTRATION_FAILED") {
      swStatusLabel = `Failed: ${swDiag.error || "Registration error"}`;
    } else {
      swStatusLabel = "Not registered yet";
    }
  }

  return {
    supported: cap.localSupported,
    permission: cap.permission,
    status: cap.localStatus,
    message: cap.localReason,
    secureContext: cap.secureContext,
    swRegistered: Boolean(swDiag?.registered),
    swReason: swDiag?.reason || null,
    swError: swDiag?.error || null,
    swStatusLabel,
  };
}

function describeConfigError(err, cap, apiBaseUrl) {
  if (!cap.online) {
    return {
      status: NOTIFICATION_STATES.OFFLINE,
      configured: false,
      enabled: false,
      message: "Device is offline — remote push sync paused. Local browser alerts remain available.",
    };
  }
  const httpStatus = err && typeof err.status === "number" ? err.status : null;
  if (httpStatus === 404 || httpStatus === 405) {
    return {
      status: NOTIFICATION_STATES.BACKEND_NOT_CONFIGURED,
      configured: false,
      enabled: false,
      message: `Remote push endpoint (/notifications/config) returned HTTP ${httpStatus} on ${apiBaseUrl}. Backend push infrastructure is not configured on this server.`,
    };
  }
  const detail = err && err.message ? err.message : "Network error";
  return {
    status: NOTIFICATION_STATES.TEMPORARY_ERROR,
    configured: false,
    enabled: false,
    message: `Remote push service at ${apiBaseUrl} could not be reached (${detail}). Local browser alerts are unaffected.`,
  };
}

async function waitForServiceWorkerReady(nav, reg, timeoutMs = 2500) {
  if (reg && reg.active) return reg;
  if (!nav?.serviceWorker?.ready) return reg;
  let timer = null;
  try {
    const readyReg = await Promise.race([
      nav.serviceWorker.ready,
      new Promise((resolve) => {
        timer = globalThis.setTimeout(() => resolve(reg), timeoutMs);
      }),
    ]);
    return readyReg || reg;
  } catch {
    return reg;
  } finally {
    if (timer !== null) {
      globalThis.clearTimeout(timer);
    }
  }
}

export function needsSubscriptionRenewal(meta, nowMs = Date.now()) {
  if (!meta || !meta.expiresAtMs) return false;
  return Number(meta.expiresAtMs) - nowMs <= RENEWAL_THRESHOLD_MS;
}

export async function reconcileNotificationState(options = {}) {
  const api = options.api || {
    getNotificationConfig,
    getSubscription,
    updateSubscription,
    deleteSubscription,
  };
  const storage = options.storage;
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const apiBaseUrl = options.apiBaseUrl || NOTIFICATION_API_BASE_URL;
  const cap = detectNotificationCapabilities(options);
  const meta = readSubscriptionMeta(storage);

  // Inspect / reuse service worker independently of remote push backend status
  let swDiag = options.swResult || null;
  if (!swDiag && cap.secureContext && cap.hasServiceWorker) {
    swDiag = await registerZeroVisServiceWorker(options);
  }
  const local = buildLocalSummary(cap, swDiag);

  let backendConfig = null;
  try {
    backendConfig = await api.getNotificationConfig();
  } catch (err) {
    const remoteFailure = describeConfigError(err, cap, apiBaseUrl);
    return {
      capabilities: cap,
      backendConfig: null,
      meta,
      swResult: swDiag,
      local,
      remote: {
        ...remoteFailure,
        apiBaseUrl,
        requirements: REMOTE_PUSH_REQUIREMENTS,
      },
      status: remoteFailure.status,
      message: remoteFailure.message,
    };
  }

  if (!backendConfig || !backendConfig.enabled) {
    const msg = "Backend proactive notifications are currently disabled by configuration.";
    return {
      capabilities: cap,
      backendConfig,
      meta,
      swResult: swDiag,
      local,
      remote: {
        status: NOTIFICATION_STATES.BACKEND_DISABLED,
        configured: true,
        enabled: false,
        apiBaseUrl,
        message: msg,
        requirements: REMOTE_PUSH_REQUIREMENTS,
      },
      status: NOTIFICATION_STATES.BACKEND_DISABLED,
      message: msg,
    };
  }

  if (!backendConfig.vapidPublicKey) {
    const msg =
      "Remote push is enabled on the server, but VAPID_PUBLIC_KEY is missing. Push subscriptions cannot be created yet.";
    return {
      capabilities: cap,
      backendConfig,
      meta,
      swResult: swDiag,
      local,
      remote: {
        status: NOTIFICATION_STATES.BACKEND_DISABLED,
        configured: true,
        enabled: false,
        apiBaseUrl,
        message: msg,
        requirements: REMOTE_PUSH_REQUIREMENTS,
      },
      status: NOTIFICATION_STATES.BACKEND_DISABLED,
      message: msg,
    };
  }

  if (cap.status !== NOTIFICATION_STATES.SUPPORTED) {
    return {
      capabilities: cap,
      backendConfig,
      meta,
      swResult: swDiag,
      local,
      remote: {
        status: cap.status,
        configured: true,
        enabled: true,
        apiBaseUrl,
        message: cap.reason,
        requirements: [],
      },
      status: cap.status,
      message: cap.reason,
    };
  }

  if (!swDiag || !swDiag.registered || !swDiag.registration) {
    const msg =
      swDiag && swDiag.reason === "DEV_HMR_PROTECTED"
        ? "Service worker not registered yet in Vite dev mode (registers when you enable notifications, or set VITE_ENABLE_DEV_SW=true)."
        : (swDiag && swDiag.error) || "Service worker is not registered yet.";
    return {
      capabilities: cap,
      backendConfig,
      meta,
      swResult: swDiag,
      local,
      remote: {
        status: NOTIFICATION_STATES.SERVICE_WORKER_UNAVAILABLE,
        configured: true,
        enabled: true,
        apiBaseUrl,
        message: msg,
        requirements: [],
      },
      status: NOTIFICATION_STATES.SERVICE_WORKER_UNAVAILABLE,
      message: msg,
    };
  }

  const reg = swDiag.registration;
  let browserSub = null;
  if (reg.pushManager && typeof reg.pushManager.getSubscription === "function") {
    browserSub = await reg.pushManager.getSubscription().catch(() => null);
  }

  // Pending backend cleanup after offline browser unsubscribe
  if (meta && meta.pendingUnsubscribe && meta.subscriptionId && meta.managementToken) {
    try {
      await api.deleteSubscription(meta.subscriptionId, meta.managementToken);
    } catch {
      // Ignore if already deleted
    }
    clearSubscriptionMeta(storage);
    const nextStatus =
      cap.permission === "granted"
        ? NOTIFICATION_STATES.PERMISSION_GRANTED
        : NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED;
    return {
      capabilities: cap,
      backendConfig,
      meta: null,
      swResult: swDiag,
      local,
      remote: {
        status: nextStatus,
        configured: true,
        enabled: true,
        apiBaseUrl,
        message: "Completed pending unsubscription.",
        requirements: [],
      },
      status: nextStatus,
      message: "Completed pending unsubscription.",
    };
  }

  // Permission revoked or missing browser sub while local metadata exists
  if (meta && !browserSub) {
    if (meta.subscriptionId && meta.managementToken) {
      await api.deleteSubscription(meta.subscriptionId, meta.managementToken).catch(() => {});
    }
    clearSubscriptionMeta(storage);
    const nextStatus =
      cap.permission === "granted"
        ? NOTIFICATION_STATES.PERMISSION_GRANTED
        : NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED;
    return {
      capabilities: cap,
      backendConfig,
      meta: null,
      swResult: swDiag,
      local,
      remote: {
        status: nextStatus,
        configured: true,
        enabled: true,
        apiBaseUrl,
        message: "Browser push subscription missing; re-enable to register.",
        requirements: [],
      },
      status: nextStatus,
      message: "Browser push subscription missing; re-enable to register.",
    };
  }

  // Browser sub exists but local managementToken missing -> recovery needed (no takeover)
  if (browserSub && (!meta || !meta.subscriptionId || !meta.managementToken)) {
    const msg =
      "Browser subscription exists without local ownership token. Click Recover Notifications to reset safely.";
    return {
      capabilities: cap,
      backendConfig,
      meta,
      browserSub,
      swResult: swDiag,
      local,
      remote: {
        status: NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED,
        configured: true,
        enabled: true,
        apiBaseUrl,
        message: msg,
        requirements: [],
      },
      status: NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED,
      message: msg,
    };
  }

  // VAPID public key rotation check
  if (
    browserSub &&
    meta &&
    meta.vapidPublicKey &&
    backendConfig.vapidPublicKey &&
    meta.vapidPublicKey !== backendConfig.vapidPublicKey
  ) {
    const msg = "Server VAPID key rotated; recover subscription to resume alerts.";
    return {
      capabilities: cap,
      backendConfig,
      meta,
      browserSub,
      swResult: swDiag,
      local,
      remote: {
        status: NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED,
        configured: true,
        enabled: true,
        apiBaseUrl,
        message: msg,
        requirements: [],
      },
      status: NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED,
      message: msg,
    };
  }

  if (browserSub && meta) {
    try {
      const serverSub = await api.getSubscription(
        meta.subscriptionId,
        meta.managementToken
      );

      // Renew automatically if nearing 7-day expiry (within 24h)
      let activeMeta = {
        ...meta,
        corridorId: serverSub.corridorId,
        language: serverSub.language,
        minSeverity: serverSub.minSeverity,
        enabled: Boolean(serverSub.enabled),
        revision: serverSub.revision,
        expiresAtMs: serverSub.expiresAtMs,
      };
      if (needsSubscriptionRenewal(activeMeta, nowMs)) {
        const renewed = await api.updateSubscription(
          meta.subscriptionId,
          meta.managementToken,
          { renew: true }
        );
        activeMeta = {
          ...activeMeta,
          revision: renewed.revision,
          expiresAtMs: renewed.expiresAtMs,
          lastRenewedAtMs: nowMs,
        };
      }
      writeSubscriptionMeta(activeMeta, storage);
      const msg = "Proactive notifications active for your selected corridor.";
      return {
        capabilities: cap,
        backendConfig,
        meta: activeMeta,
        browserSub,
        swResult: swDiag,
        local,
        remote: {
          status: NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE,
          configured: true,
          enabled: true,
          apiBaseUrl,
          message: msg,
          requirements: [],
        },
        status: NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE,
        message: msg,
      };
    } catch (err) {
      if (err && (err.status === 404 || err.status === 403 || err.status === 401)) {
        const nextStatus =
          err.status === 404
            ? NOTIFICATION_STATES.SUBSCRIPTION_EXPIRED
            : NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED;
        const msg =
          err.status === 404
            ? "Subscription expired or removed on server; click Recover to re-subscribe."
            : "Ownership token invalid on server; click Recover to re-subscribe cleanly.";
        return {
          capabilities: cap,
          backendConfig,
          meta,
          browserSub,
          swResult: swDiag,
          local,
          remote: {
            status: nextStatus,
            configured: true,
            enabled: true,
            apiBaseUrl,
            message: msg,
            requirements: [],
          },
          status: nextStatus,
          message: msg,
        };
      }
      const msg = err && err.message ? err.message : "Failed to verify subscription.";
      return {
        capabilities: cap,
        backendConfig,
        meta,
        browserSub,
        swResult: swDiag,
        local,
        remote: {
          status: NOTIFICATION_STATES.TEMPORARY_ERROR,
          configured: true,
          enabled: true,
          apiBaseUrl,
          message: msg,
          requirements: [],
        },
        status: NOTIFICATION_STATES.TEMPORARY_ERROR,
        message: msg,
      };
    }
  }

  const nextStatus =
    cap.permission === "granted"
      ? NOTIFICATION_STATES.PERMISSION_GRANTED
      : NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED;
  return {
    capabilities: cap,
    backendConfig,
    meta: null,
    swResult: swDiag,
    local,
    remote: {
      status: nextStatus,
      configured: true,
      enabled: true,
      apiBaseUrl,
      message: "Remote push backend is ready. Enable notifications to subscribe.",
      requirements: [],
    },
    status: nextStatus,
    message: "Notifications are not enabled yet.",
  };
}

/**
 * Capability A: Enable local browser notifications without requiring a backend or VAPID key.
 * Requests permission strictly inside a user click gesture and registers/reuses /sw.js.
 */
export async function enableLocalNotifications(options = {}) {
  const notifApi =
    options.NotificationObj ??
    (typeof Notification !== "undefined" ? Notification : null);
  const nav = options.navigatorObj ?? (typeof navigator !== "undefined" ? navigator : null);
  const cap = detectNotificationCapabilities(options);

  if (!cap.localSupported || !notifApi) {
    throw new Error(cap.localReason || "Browser does not support local notifications.");
  }

  if (notifApi.permission === "denied") {
    throw new Error(
      "Notifications are blocked in your browser. Open Site Settings, set Notifications to Allow, and reload."
    );
  }

  if (notifApi.permission !== "granted") {
    const result = await notifApi.requestPermission();
    if (result === "denied") {
      throw new Error(
        "Notification permission was denied. Enable notifications in browser site settings."
      );
    }
    if (result !== "granted") {
      throw new Error(
        "Notification permission was dismissed. Click Enable Notifications again to allow alerts."
      );
    }
  }

  let swResult = options.swResult || null;
  if (!swResult && cap.hasServiceWorker) {
    swResult = await registerZeroVisServiceWorker({
      ...options,
      forceDev: true,
    });
    if (swResult.registered && swResult.registration) {
      swResult = {
        ...swResult,
        registration: await waitForServiceWorkerReady(nav, swResult.registration),
      };
    }
  }

  const usesSw = Boolean(
    swResult?.registered &&
      swResult?.registration &&
      typeof swResult.registration.showNotification === "function"
  );

  return {
    permission: "granted",
    swResult,
    deliveryMode: usesSw ? "service-worker" : "window-notification",
    swError: swResult && !swResult.registered ? swResult.error || swResult.reason : null,
  };
}

/**
 * Capability A: Send a real local browser test notification (works in dev and prod builds).
 * Never fakes delivery; records local history only after the browser call succeeds.
 */
export async function sendLocalTestNotification(
  {
    corridorId = "yamuna-expressway",
    language = "en-IN",
    severity = "PATCHY_FOG",
    category = null,
    notifications = null,
  } = {},
  options = {}
) {
  const notifApi =
    options.NotificationObj ??
    (typeof Notification !== "undefined" ? Notification : null);
  const nav = options.navigatorObj ?? (typeof navigator !== "undefined" ? navigator : null);
  const cap = detectNotificationCapabilities(options);

  if (notifications && notifications.masterEnabled === false) {
    throw new Error("Notifications are turned off. Enable Notifications first to send a test alert.");
  }
  if (!cap.localSupported || !notifApi) {
    throw new Error(cap.localReason || "Browser does not support local notifications.");
  }
  if (notifApi.permission === "denied") {
    throw new Error(
      "Notifications are blocked in your browser site settings. Set Notifications to Allow and reload."
    );
  }
  if (notifApi.permission !== "granted") {
    throw new Error(
      "Browser notification permission has not been granted yet. Click Enable Notifications first."
    );
  }

  let swResult = options.swResult || null;
  if (!swResult && cap.hasServiceWorker) {
    swResult = await registerZeroVisServiceWorker({
      ...options,
      forceDev: true,
    });
    if (swResult.registered && swResult.registration) {
      swResult = {
        ...swResult,
        registration: await waitForServiceWorkerReady(nav, swResult.registration),
      };
    }
  }

  const resolvedSeverity =
    severity === "CRITICAL"
      ? "PILEUP_RISK"
      : severity === "HIGH_AND_CRITICAL"
        ? "HIGH"
        : severity === "ALL"
          ? "PATCHY_FOG"
          : severity;
  const resolvedCategory =
    category || (resolvedSeverity === "PILEUP_RISK" ? "pileup" : "fog");

  const nowMs = Date.now();
  const payload = {
    schemaVersion: "1.0",
    eventId: `${corridorId}#ttp0sb#v1#g0#${resolvedSeverity}#local-test-${nowMs}`,
    title:
      language === "hi-IN"
        ? "ZeroVis लोकल परीक्षण अलर्ट"
        : "ZeroVis Local Test Alert",
    body:
      language === "hi-IN"
        ? `${corridorId} के लिए लोकल सुरक्षा अलर्ट इस डिवाइस पर काम कर रहे हैं।`
        : `Local safety alerts are working on this device for ${corridorId}.`,
    severity: resolvedSeverity,
    category: resolvedCategory,
    source: "local",
    corridorId,
    geohash: "ttp0sb",
    language,
    occurredAtMs: nowMs,
    expiresAtMs: nowMs + 180_000,
    simulation: true,
    historical: true,
  };

  let deliveryMode = "window-notification";
  let swWarning = null;

  if (
    swResult?.registered &&
    swResult?.registration &&
    typeof swResult.registration.showNotification === "function"
  ) {
    try {
      await swResult.registration.showNotification(payload.title, {
        body: payload.body,
        icon: "/icons/icon-192.png",
        tag: `zerovis-local-test-${corridorId}`,
        data: { corridorId, simulation: true, localTest: true },
      });
      deliveryMode = "service-worker";
    } catch (swErr) {
      swWarning = swErr?.message || "Service worker showNotification failed; fell back to Notification API.";
    }
  } else if (swResult && !swResult.registered && swResult.error) {
    swWarning = swResult.error;
  }

  if (deliveryMode !== "service-worker") {
    if (typeof notifApi !== "function") {
      throw new Error(
        swWarning ||
          "Service worker notification failed and window Notification constructor is unavailable."
      );
    }
    new notifApi(payload.title, {
      body: payload.body,
      icon: "/icons/icon-192.png",
      tag: `zerovis-local-test-${corridorId}`,
    });
  }

  const record = { ...payload, receivedAtMs: nowMs };
  const history = await appendLocalHistoryRecord(record, options);
  return {
    history,
    record,
    deliveryMode,
    swWarning,
    swResult,
  };
}

/**
 * Capability B: Enable remote Web Push (requires backend /notifications/config + VAPID key).
 */
export async function enableNotifications(
  { corridorId, language, minSeverity = "PATCHY_FOG", vapidPublicKey },
  options = {}
) {
  const notifApi =
    options.NotificationObj ??
    (typeof Notification !== "undefined" ? Notification : null);
  const api = options.api || { createSubscription, getNotificationConfig };
  const storage = options.storage;
  const cap = detectNotificationCapabilities(options);

  if (!cap.supported) {
    throw new Error(cap.reason || "Browser does not support Web Push notifications.");
  }

  // Request permission IMMEDIATELY inside user gesture before async config/SW calls
  if (notifApi.permission !== "granted") {
    const result = await notifApi.requestPermission();
    if (result !== "granted") {
      throw new Error(
        "Notification permission was denied. Enable notifications in browser site settings."
      );
    }
  }

  const pubKey =
    vapidPublicKey ||
    (await api.getNotificationConfig().then((c) => {
      if (!c.enabled || !c.vapidPublicKey) {
        throw new Error("Notifications are currently disabled on the backend.");
      }
      return c.vapidPublicKey;
    }));

  const appServerKey = urlBase64ToUint8Array(pubKey);
  const swRes =
    options.swResult ||
    (await registerZeroVisServiceWorker({ ...options, forceDev: true }));
  if (!swRes.registered || !swRes.registration || !swRes.registration.pushManager) {
    throw new Error(
      swRes.error || "Service worker PushManager is unavailable."
    );
  }

  let browserSub = await swRes.registration.pushManager.getSubscription();
  let createdFreshBrowserSub = false;
  if (!browserSub) {
    browserSub = await swRes.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: appServerKey,
    });
    createdFreshBrowserSub = true;
  }

  const subPayload = serializePushSubscription(browserSub);
  const existingMeta = readSubscriptionMeta(storage);

  try {
    const resp = await api.createSubscription(
      {
        corridorId,
        language,
        minSeverity,
        subscription: subPayload,
      },
      {
        managementToken: existingMeta ? existingMeta.managementToken : undefined,
      }
    );

    const saved = {
      subscriptionId: resp.subscriptionId,
      managementToken:
        resp.managementToken ||
        (existingMeta ? existingMeta.managementToken : null),
      corridorId: resp.corridorId,
      language: resp.language,
      minSeverity: resp.minSeverity,
      enabled: Boolean(resp.enabled),
      revision: resp.revision || 1,
      expiresAtMs: resp.expiresAtMs,
      lastRenewedAtMs: Date.now(),
      vapidPublicKey: pubKey,
      pendingUnsubscribe: false,
    };
    writeSubscriptionMeta(saved, storage);
    return saved;
  } catch (err) {
    if (createdFreshBrowserSub && typeof browserSub.unsubscribe === "function") {
      await browserSub.unsubscribe().catch(() => {});
    }
    throw err;
  }
}

export async function updateNotificationPreferences(updates, options = {}) {
  const api = options.api || { updateSubscription };
  const storage = options.storage;
  const meta = readSubscriptionMeta(storage);
  if (!meta || !meta.subscriptionId || !meta.managementToken) {
    throw new Error("No active local subscription metadata found.");
  }
  const resp = await api.updateSubscription(
    meta.subscriptionId,
    meta.managementToken,
    { ...updates, renew: true }
  );
  const next = {
    ...meta,
    corridorId: resp.corridorId,
    language: resp.language,
    minSeverity: resp.minSeverity,
    enabled: Boolean(resp.enabled),
    revision: resp.revision,
    expiresAtMs: resp.expiresAtMs,
    lastRenewedAtMs: Date.now(),
  };
  writeSubscriptionMeta(next, storage);
  return next;
}

export async function disableNotifications(options = {}) {
  const api = options.api || { deleteSubscription };
  const storage = options.storage;
  const meta = readSubscriptionMeta(storage);
  const swRes = options.swResult || (await registerZeroVisServiceWorker(options));

  if (
    swRes.registration &&
    swRes.registration.pushManager &&
    typeof swRes.registration.pushManager.getSubscription === "function"
  ) {
    const browserSub = await swRes.registration.pushManager
      .getSubscription()
      .catch(() => null);
    if (browserSub && typeof browserSub.unsubscribe === "function") {
      await browserSub.unsubscribe().catch(() => {});
    }
  }

  let backendDeleted = false;
  if (meta && meta.subscriptionId && meta.managementToken) {
    try {
      await api.deleteSubscription(meta.subscriptionId, meta.managementToken);
      backendDeleted = true;
    } catch (err) {
      if (err && err.status === 404) {
        backendDeleted = true;
      } else {
        writeSubscriptionMeta(
          { ...meta, enabled: false, pendingUnsubscribe: true },
          storage
        );
        return {
          unsubscribedBrowser: true,
          backendDeleted: false,
          pendingCleanup: true,
        };
      }
    }
  } else {
    backendDeleted = true;
  }

  clearSubscriptionMeta(storage);
  return {
    unsubscribedBrowser: true,
    backendDeleted,
    pendingCleanup: false,
  };
}

export async function recoverNotificationSubscription(
  { corridorId, language, minSeverity = "PATCHY_FOG", vapidPublicKey },
  options = {}
) {
  const swRes =
    options.swResult ||
    (await registerZeroVisServiceWorker({ ...options, forceDev: true }));
  if (
    swRes.registration &&
    swRes.registration.pushManager &&
    typeof swRes.registration.pushManager.getSubscription === "function"
  ) {
    const browserSub = await swRes.registration.pushManager
      .getSubscription()
      .catch(() => null);
    if (browserSub && typeof browserSub.unsubscribe === "function") {
      await browserSub.unsubscribe().catch(() => {});
    }
  }
  clearSubscriptionMeta(options.storage);
  return enableNotifications(
    { corridorId, language, minSeverity, vapidPublicKey },
    { ...options, swResult: swRes }
  );
}

export async function triggerLocalDemoNotification(
  { corridorId = "yamuna-expressway", language = "en-IN", severity = "PILEUP_RISK" },
  options = {}
) {
  const isDev =
    options.isDev !== undefined
      ? Boolean(options.isDev)
      : Boolean(import.meta.env && import.meta.env.DEV);
  if (!isDev) {
    throw new Error("Local demonstration alerts are disabled in production builds.");
  }

  const nowMs = Date.now();
  const payload = {
    schemaVersion: "1.0",
    eventId: `${corridorId}#ttp0sb#v1#g0#${severity}#demo-${nowMs}`,
    title:
      language === "hi-IN"
        ? "ZeroVis सिमुलेशन अलर्ट (लोकल डेमो)"
        : "ZeroVis Simulation Alert (Local Demo)",
    body:
      language === "hi-IN"
        ? `${corridorId} पर सिमुलेटेड ${severity === "PILEUP_RISK" ? "गंभीर" : "आंशिक"} कोहरे का लोकल डेमो परीक्षण।`
        : `Local browser demonstration of a simulated ${severity} alert on ${corridorId}.`,
    severity,
    corridorId,
    geohash: "ttp0sb",
    language,
    occurredAtMs: nowMs,
    expiresAtMs: nowMs + 180_000,
    simulation: true,
    historical: true,
  };

  if (
    options.registration &&
    typeof options.registration.showNotification === "function"
  ) {
    await options.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icons/icon-192.png",
      tag: `zerovis-demo-${corridorId}`,
      data: { corridorId, simulation: true },
    });
  }

  return appendLocalHistoryRecord(
    { ...payload, receivedAtMs: nowMs },
    options
  );
}

export { readNotificationHistory, clearNotificationHistory };
