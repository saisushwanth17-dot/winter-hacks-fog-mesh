import { useEffect, useState } from "react";
import {
  NOTIFICATION_STATES,
  SUPPORTED_CORRIDORS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_SEVERITIES,
  disableNotifications,
  enableLocalNotifications,
  enableNotifications,
  reconcileNotificationState,
  recoverNotificationSubscription,
  sendLocalTestNotification,
  triggerLocalDemoNotification,
  updateNotificationPreferences,
} from "../services/pushNotificationService";

function logDevDiagnostic(event, details) {
  if (!import.meta.env.DEV) return;
  console.debug(`[ZeroVis Notifications] ${event}`, details);
}

function toUserFriendlyError(err, fallback) {
  const msg = String(err?.message || "");
  if (/blocked|denied/i.test(msg)) {
    return "To turn on alerts, allow notifications for ZeroVis in your browser settings and reload the page.";
  }
  if (/dismissed/i.test(msg)) {
    return "Allow notifications when prompted to receive safety alerts on this device.";
  }
  if (/https|secure/i.test(msg)) {
    return "Open ZeroVis over a secure HTTPS connection to turn on notifications.";
  }
  if (/not support|notification api/i.test(msg)) {
    return "Your browser doesn't support device notifications.";
  }
  return fallback;
}

const DEFAULT_NOTIFICATION_SERVICE = {
  reconcileNotificationState,
  enableLocalNotifications,
  sendLocalTestNotification,
  enableNotifications,
  updateNotificationPreferences,
  disableNotifications,
  recoverNotificationSubscription,
  triggerLocalDemoNotification,
};

export default function NotificationSettings({
  onHistoryUpdated,
  installPromptEvent,
  isStandalone,
  onClearInstallPrompt,
  initialCorridorId = "yamuna-expressway",
  service = null,
}) {
  const ops = service || DEFAULT_NOTIFICATION_SERVICE;

  const [corridorId, setCorridorId] = useState(initialCorridorId);
  const [language, setLanguage] = useState("en-IN");
  const [minSeverity, setMinSeverity] = useState("PATCHY_FOG");
  const [stateInfo, setStateInfo] = useState({
    status: NOTIFICATION_STATES.PERMISSION_NOT_REQUESTED,
    capabilities: { supported: true, localSupported: true, ios: false, standalone: false },
    backendConfig: null,
    local: null,
    remote: null,
    meta: null,
    swResult: null,
  });
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [actionNotice, setActionNotice] = useState("");

  useEffect(() => {
    let active = true;
    const syncState = () => {
      ops
        .reconcileNotificationState()
        .then((res) => {
          if (!active) return;
          setStateInfo(res);
          logDevDiagnostic("reconcile", {
            status: res.status,
            localStatus: res.local?.status ?? null,
            localPermission: res.local?.permission ?? res.capabilities?.permission ?? null,
            swRegistered: res.local?.swRegistered ?? null,
            swReason: res.local?.swReason ?? null,
            swError: res.local?.swError ?? null,
            remoteStatus: res.remote?.status ?? null,
          });
          if (res.meta) {
            if (res.meta.corridorId) setCorridorId(res.meta.corridorId);
            if (res.meta.language) setLanguage(res.meta.language);
            if (res.meta.minSeverity) setMinSeverity(res.meta.minSeverity);
          }
        })
        .catch((err) => {
          if (!active) return;
          logDevDiagnostic("reconcile-error", { message: err?.message });
        });
    };
    syncState();

    const handleStorage = (event) => {
      if (!event || !event.key || event.key === "zerovis.notification.subscription.v1") {
        syncState();
      }
    };
    if (typeof window !== "undefined") {
      window.addEventListener("storage", handleStorage);
    }

    return () => {
      active = false;
      if (typeof window !== "undefined") {
        window.removeEventListener("storage", handleStorage);
      }
    };
  }, [ops]);

  const refreshState = async () => {
    const res = await ops.reconcileNotificationState();
    setStateInfo(res);
    return res;
  };

  // Resolve current browser notification capability cleanly (including legacy mock shapes)
  const cap = stateInfo.capabilities || {};
  const local = stateInfo.local || null;
  const secureContext = local ? Boolean(local.secureContext) : cap.secureContext !== false;
  const localSupported = local
    ? Boolean(local.supported)
    : cap.localSupported !== undefined
      ? Boolean(cap.localSupported)
      : Boolean(cap.supported !== false && cap.hasNotification !== false);
  const permission =
    local?.permission ||
    cap.permission ||
    (stateInfo.status === NOTIFICATION_STATES.PERMISSION_DENIED
      ? "denied"
      : stateInfo.status === NOTIFICATION_STATES.PERMISSION_GRANTED ||
          stateInfo.status === NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE
        ? "granted"
        : "default");

  const isDenied = permission === "denied";
  const isUnsupported =
    !secureContext ||
    !localSupported ||
    permission === "unsupported" ||
    stateInfo.status === NOTIFICATION_STATES.UNSUPPORTED_BROWSER ||
    stateInfo.status === NOTIFICATION_STATES.INSECURE_CONTEXT;
  const isNotificationsOn = !isUnsupported && permission === "granted";

  const isRemoteActive = stateInfo.status === NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE;
  const needsRecovery =
    stateInfo.status === NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED ||
    stateInfo.status === NOTIFICATION_STATES.SUBSCRIPTION_EXPIRED;
  const backendEnabled = Boolean(stateInfo.backendConfig?.enabled);

  const handleTestNotification = async () => {
    setBusy(true);
    setErrorMsg("");
    setActionNotice("");
    try {
      // Request permission inside user click gesture if not granted yet
      if (permission !== "granted" && typeof ops.enableLocalNotifications === "function") {
        const enabledRes = await ops.enableLocalNotifications();
        logDevDiagnostic("enable-local", {
          deliveryMode: enabledRes?.deliveryMode ?? null,
          swError: enabledRes?.swError ?? null,
        });
      }

      if (typeof ops.sendLocalTestNotification === "function") {
        const result = await ops.sendLocalTestNotification({
          corridorId,
          language,
          severity: minSeverity,
        });
        logDevDiagnostic("local-test", {
          deliveryMode: result?.deliveryMode ?? null,
          swWarning: result?.swWarning ?? null,
        });
        await refreshState().catch(() => {});
        if (typeof onHistoryUpdated === "function") {
          onHistoryUpdated(result.history);
        }
        setActionNotice("Test notification sent to this device.");
      } else {
        const updatedHistory = await ops.triggerLocalDemoNotification(
          { corridorId, language, severity: minSeverity },
          { registration: stateInfo.swResult?.registration || null }
        );
        await refreshState().catch(() => {});
        if (typeof onHistoryUpdated === "function") {
          onHistoryUpdated(updatedHistory);
        }
        setActionNotice("Test notification sent to this device.");
      }

      // Preserve future remote Web Push auto-subscription path when backend is enabled
      if (
        backendEnabled &&
        !isRemoteActive &&
        !needsRecovery &&
        typeof ops.enableNotifications === "function"
      ) {
        await ops
          .enableNotifications({
            corridorId,
            language,
            minSeverity,
            vapidPublicKey: stateInfo.backendConfig?.vapidPublicKey || undefined,
          })
          .then(() => refreshState())
          .catch((remoteErr) => {
            logDevDiagnostic("remote-subscribe-skipped", { message: remoteErr?.message });
          });
      }
    } catch (err) {
      logDevDiagnostic("test-notification-error", { message: err?.message });
      await refreshState().catch(() => {});
      setErrorMsg(
        toUserFriendlyError(
          err,
          "Could not send a test notification right now. Please check your browser settings and try again."
        )
      );
    } finally {
      setBusy(false);
    }
  };

  const handleInstallPwa = async () => {
    setErrorMsg("");
    setActionNotice("");
    if (isStandalone) {
      setActionNotice("ZeroVis is already installed on this device.");
      return;
    }
    if (installPromptEvent && typeof installPromptEvent.prompt === "function") {
      try {
        await installPromptEvent.prompt();
        if (typeof onClearInstallPrompt === "function") {
          onClearInstallPrompt();
        }
      } catch {
        // User dismissed install prompt
      }
      return;
    }
    if (cap.ios) {
      setActionNotice(
        "To install ZeroVis on iPhone or iPad, tap Share in Safari and choose Add to Home Screen."
      );
    } else {
      setActionNotice(
        "To install ZeroVis, use your browser menu and choose Install app or Add to Home Screen."
      );
    }
  };

  const handleUpdatePreferences = async () => {
    setBusy(true);
    setErrorMsg("");
    setActionNotice("");
    try {
      await ops.updateNotificationPreferences({
        corridorId,
        language,
        minSeverity,
      });
      await refreshState();
      setActionNotice("Alert preferences saved.");
    } catch (err) {
      logDevDiagnostic("update-error", { message: err?.message });
      setErrorMsg("Could not save alert preferences right now. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async () => {
    setBusy(true);
    setErrorMsg("");
    setActionNotice("");
    try {
      await ops.recoverNotificationSubscription({
        corridorId,
        language,
        minSeverity,
        vapidPublicKey: stateInfo.backendConfig?.vapidPublicKey || undefined,
      });
      await refreshState();
      setActionNotice("Alert settings refreshed for this device.");
    } catch (err) {
      logDevDiagnostic("recover-error", { message: err?.message });
      setErrorMsg(
        toUserFriendlyError(
          err,
          "Could not refresh alert settings right now. Please try again."
        )
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    setErrorMsg("");
    setActionNotice("");
    try {
      const res = await ops.disableNotifications();
      await refreshState();
      setActionNotice(
        res?.pendingCleanup
          ? "Alerts turned off on this device."
          : "Alerts turned off. Your alert history is saved."
      );
    } catch (err) {
      logDevDiagnostic("disable-error", { message: err?.message });
      setErrorMsg("Could not turn off alerts right now. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="panel notif-panel notif-user-panel"
      aria-labelledby="zerovis-notif-heading"
    >
      <div className="notif-user-header">
        <div>
          <h2 id="zerovis-notif-heading" className="notif-user-title">
            Stay informed on the road
          </h2>
          <p className="notif-user-desc">
            Receive important visibility and expressway safety alerts while using ZeroVis.
          </p>
        </div>

        <span
          className={`notif-state-pill ${isNotificationsOn ? "is-on" : "is-off"}`}
          role="status"
        >
          <i aria-hidden="true" />
          <span>
            Browser notifications: {isNotificationsOn ? "ON" : "OFF"}
          </span>
        </span>
      </div>

      <div className="notif-form-grid">
        <div className="notif-field">
          <label htmlFor="notif-corridor-select">Expressway Corridor</label>
          <select
            id="notif-corridor-select"
            value={corridorId}
            onChange={(e) => setCorridorId(e.target.value)}
            disabled={busy}
          >
            {SUPPORTED_CORRIDORS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        <div className="notif-field">
          <label htmlFor="notif-language-select">Alert Language</label>
          <select
            id="notif-language-select"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            disabled={busy}
          >
            {SUPPORTED_LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>

        <div className="notif-field">
          <label htmlFor="notif-severity-select">Alert Threshold</label>
          <select
            id="notif-severity-select"
            value={minSeverity}
            onChange={(e) => setMinSeverity(e.target.value)}
            disabled={busy}
          >
            {SUPPORTED_SEVERITIES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {isUnsupported && (
        <p className="notif-guidance" role="note">
          {!secureContext
            ? "Open ZeroVis over a secure HTTPS connection to turn on notifications."
            : "Your browser doesn't support device notifications."}
        </p>
      )}

      {!isUnsupported && isDenied && (
        <p className="notif-guidance" role="note">
          To turn on alerts, allow notifications for ZeroVis in your browser settings
          and reload the page.
        </p>
      )}

      {errorMsg && (
        <p className="notif-error" role="alert">
          {errorMsg}
        </p>
      )}
      {actionNotice && (
        <p className="notif-success" role="status">
          {actionNotice}
        </p>
      )}

      <div className="notif-user-actions">
        <button
          type="button"
          className="notif-btn notif-btn-sage"
          onClick={() => void handleTestNotification()}
          disabled={busy || isUnsupported || isDenied}
        >
          {busy ? "Sending..." : "Test Notification"}
        </button>

        <button
          type="button"
          className="notif-btn notif-btn-ghost"
          onClick={() => void handleInstallPwa()}
          disabled={busy || isStandalone}
        >
          {isStandalone ? "ZeroVis Installed" : "Install ZeroVis"}
        </button>

        {isRemoteActive && (
          <>
            <button
              type="button"
              className="notif-btn notif-btn-secondary"
              onClick={() => void handleUpdatePreferences()}
              disabled={busy}
            >
              Save Preferences
            </button>
            <button
              type="button"
              className="notif-btn notif-btn-secondary"
              onClick={() => void handleDisable()}
              disabled={busy}
            >
              Disable Alerts
            </button>
          </>
        )}

        {needsRecovery && (
          <>
            <button
              type="button"
              className="notif-btn notif-btn-warn"
              onClick={() => void handleRecover()}
              disabled={busy || !backendEnabled || isUnsupported || isDenied}
            >
              Refresh Alerts
            </button>
            <button
              type="button"
              className="notif-btn notif-btn-secondary"
              onClick={() => void handleDisable()}
              disabled={busy}
            >
              Disable Alerts
            </button>
          </>
        )}
      </div>
    </section>
  );
}
