/**
 * ZeroVis Service Worker Registration & Update Lifecycle Helper.
 */

export function isLocalhostOrigin(loc = typeof window !== "undefined" ? window.location : null) {
  if (!loc) return false;
  const host = String(loc.hostname || "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

export function isSecureContextForSw(win = typeof window !== "undefined" ? window : null) {
  if (!win) return false;
  return Boolean(win.isSecureContext || isLocalhostOrigin(win.location));
}

export function isServiceWorkerSupported(
  nav = typeof navigator !== "undefined" ? navigator : null,
  win = typeof window !== "undefined" ? window : null
) {
  return Boolean(nav && "serviceWorker" in nav && isSecureContextForSw(win));
}

export async function registerZeroVisServiceWorker(options = {}) {
  const nav = options.navigatorObj || (typeof navigator !== "undefined" ? navigator : null);
  const win = options.windowObj || (typeof window !== "undefined" ? window : null);
  const isDev =
    options.isDev !== undefined
      ? Boolean(options.isDev)
      : Boolean(import.meta.env && import.meta.env.DEV);
  const enableDevSw =
    options.enableDevSw !== undefined
      ? Boolean(options.enableDevSw)
      : String(import.meta.env?.VITE_ENABLE_DEV_SW || "").toLowerCase() === "true";

  if (!nav || !("serviceWorker" in nav)) {
    return {
      supported: false,
      secureContext: isSecureContextForSw(win),
      registered: false,
      reason: "SERVICE_WORKER_UNSUPPORTED",
      registration: null,
    };
  }

  if (!isSecureContextForSw(win)) {
    return {
      supported: true,
      secureContext: false,
      registered: false,
      reason: "INSECURE_CONTEXT",
      registration: null,
    };
  }

  if (isDev && !enableDevSw && !options.forceDev) {
    const existing = await nav.serviceWorker.getRegistration("/").catch(() => null);
    return {
      supported: true,
      secureContext: true,
      registered: Boolean(existing),
      scope: existing ? existing.scope : "/",
      devSkipped: !existing,
      reason: existing ? "EXISTING_REGISTRATION" : "DEV_HMR_PROTECTED",
      registration: existing || null,
    };
  }

  try {
    let registration = await nav.serviceWorker.getRegistration("/");
    if (!registration) {
      registration = await nav.serviceWorker.register("/sw.js", { scope: "/" });
    }

    if (typeof options.onUpdateAvailable === "function") {
      if (registration.waiting) {
        options.onUpdateAvailable(registration);
      }
      if (typeof registration.addEventListener === "function") {
        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && nav.serviceWorker.controller) {
              options.onUpdateAvailable(registration);
            }
          });
        });
      }
    }

    return {
      supported: true,
      secureContext: true,
      registered: true,
      scope: registration.scope || "/",
      hasActive: Boolean(registration.active),
      hasWaiting: Boolean(registration.waiting),
      registration,
      reason: "REGISTERED",
    };
  } catch (err) {
    return {
      supported: true,
      secureContext: true,
      registered: false,
      reason: "REGISTRATION_FAILED",
      error: err && err.message ? err.message : "Service worker registration failed",
      registration: null,
    };
  }
}

export async function getZeroVisSwDiagnostics(nav = typeof navigator !== "undefined" ? navigator : null) {
  if (!nav || !("serviceWorker" in nav)) {
    return { supported: false, registered: false, controlled: false, scope: null };
  }
  const reg = await nav.serviceWorker.getRegistration("/").catch(() => null);
  return {
    supported: true,
    registered: Boolean(reg),
    controlled: Boolean(nav.serviceWorker.controller),
    scope: reg ? reg.scope : null,
    active: Boolean(reg && reg.active),
    waiting: Boolean(reg && reg.waiting),
  };
}
