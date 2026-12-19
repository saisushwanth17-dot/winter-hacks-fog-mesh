import { useEffect, useState } from "react";
import {
  NOTIFICATION_STATES,
  SUPPORTED_CORRIDORS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_SEVERITIES,
  disableNotifications,
  enableNotifications,
  reconcileNotificationState,
  recoverNotificationSubscription,
  triggerLocalDemoNotification,
  updateNotificationPreferences,
} from "../services/pushNotificationService";

function formatExpiry(expiresAtMs) {
  if (!expiresAtMs) return "Not registered";
  const diffHours = Math.round((expiresAtMs - Date.now()) / (60 * 60 * 1000));
  const dateStr = new Date(expiresAtMs).toLocaleDateString();
  if (diffHours <= 0) return `Expired (${dateStr})`;
  if (diffHours < 24) return `Expires in ${diffHours}h (${dateStr})`;
  return `Active through ${dateStr} (${Math.round(diffHours / 24)}d)`;
}

function getStatusBadge(status) {
  switch (status) {
    case NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE:
      return { label: "ACTIVE", tone: "clear" };
    case NOTIFICATION_STATES.BACKEND_DISABLED:
      return { label: "DISABLED ON SERVER", tone: "muted" };
    case NOTIFICATION_STATES.PERMISSION_DENIED:
      return { label: "PERMISSION BLOCKED", tone: "danger" };
    case NOTIFICATION_STATES.INSTALLATION_REQUIRED:
      return { label: "INSTALL REQUIRED (iOS)", tone: "warn" };
    case NOTIFICATION_STATES.UNSUPPORTED_BROWSER:
    case NOTIFICATION_STATES.INSECURE_CONTEXT:
      return { label: "UNSUPPORTED", tone: "muted" };
    case NOTIFICATION_STATES.SUBSCRIPTION_EXPIRED:
    case NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED:
      return { label: "RECOVERY NEEDED", tone: "warn" };
    case NOTIFICATION_STATES.OFFLINE:
      return { label: "OFFLINE", tone: "warn" };
    case NOTIFICATION_STATES.TEMPORARY_ERROR:
      return { label: "UNAVAILABLE", tone: "warn" };
    default:
      return { label: "STANDBY", tone: "idle" };
  }
}

const DEFAULT_NOTIFICATION_SERVICE = {
  reconcileNotificationState,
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
    message: "Checking browser and notification service readiness...",
    capabilities: { supported: true, ios: false, standalone: false },
    backendConfig: null,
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
          if (res.meta) {
            if (res.meta.corridorId) setCorridorId(res.meta.corridorId);
            if (res.meta.language) setLanguage(res.meta.language);
            if (res.meta.minSeverity) setMinSeverity(res.meta.minSeverity);
          }
        })
        .catch((err) => {
          if (!active) return;
          setErrorMsg(err?.message || "Unable to verify notification status.");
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

  const handleEnable = async () => {
    setBusy(true);
    setErrorMsg("");
    setActionNotice("");
    try {
      await ops.enableNotifications({
        corridorId,
        language,
        minSeverity,
        vapidPublicKey: stateInfo.backendConfig?.vapidPublicKey || undefined,
      });
      await refreshState();
      setActionNotice("Pre-trip simulated corridor alerts enabled for this browser.");
    } catch (err) {
      setErrorMsg(err?.message || "Failed to enable notifications.");
    } finally {
      setBusy(false);
    }
  };

  const handleUpdate = async () => {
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
      setActionNotice("Notification preferences updated and 7-day registration renewed.");
    } catch (err) {
      setErrorMsg(err?.message || "Failed to update preferences.");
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
      setActionNotice("Subscription recovered with fresh browser registration.");
    } catch (err) {
      setErrorMsg(err?.message || "Failed to recover subscription.");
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
        res.pendingCleanup
          ? "Browser notifications stopped. Backend cleanup will complete once online."
          : "Notifications disabled for this browser. Local history remains preserved."
      );
    } catch (err) {
      setErrorMsg(err?.message || "Failed to disable notifications.");
    } finally {
      setBusy(false);
    }
  };

  const handleInstallPwa = async () => {
    if (!installPromptEvent || typeof installPromptEvent.prompt !== "function") {
      return;
    }
    try {
      await installPromptEvent.prompt();
      if (typeof onClearInstallPrompt === "function") {
        onClearInstallPrompt();
      }
    } catch {
      // User dismissed install dialog
    }
  };

  const handleLocalDemo = async () => {
    if (!import.meta.env.DEV) return;
    setBusy(true);
    setErrorMsg("");
    setActionNotice("");
    try {
      const updatedHistory = await ops.triggerLocalDemoNotification(
        { corridorId, language, severity: "PILEUP_RISK" },
        { registration: stateInfo.swResult?.registration || null }
      );
      if (typeof onHistoryUpdated === "function") {
        onHistoryUpdated(updatedHistory);
      }
      setActionNotice(
        "Local browser simulation alert recorded (dev-only mock; not remote Web Push)."
      );
    } catch (err) {
      setErrorMsg(err?.message || "Unable to trigger local demo notification.");
    } finally {
      setBusy(false);
    }
  };

  const badge = getStatusBadge(stateInfo.status);
  const isActive = stateInfo.status === NOTIFICATION_STATES.SUBSCRIPTION_ACTIVE;
  const needsRecovery =
    stateInfo.status === NOTIFICATION_STATES.SUBSCRIPTION_RECOVERY_REQUIRED ||
    stateInfo.status === NOTIFICATION_STATES.SUBSCRIPTION_EXPIRED;
  const backendEnabled = Boolean(stateInfo.backendConfig?.enabled);
  const capSupported = Boolean(stateInfo.capabilities?.supported);

  return (
    <section
      className="panel notif-panel"
      aria-labelledby="zerovis-notif-heading"
    >
      <div className="section-heading">
        <div>
          <span className="section-kicker">PWA / PRE-TRIP WEB PUSH</span>
          <h2 id="zerovis-notif-heading">Proactive Hazard Notifications</h2>
        </div>
        <span className={`notif-badge notif-tone-${badge.tone}`} role="status">
          {badge.label}
        </span>
      </div>

      <p className="notif-disclaimer">
        Free &middot; No account required &middot; Configure while stationary &middot;
        Simulation alerts only — delivery depends on browser, device, and network
        availability.
      </p>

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

      <div className="notif-meta-row">
        <span>{stateInfo.message}</span>
        {stateInfo.meta?.expiresAtMs ? (
          <span className="notif-expiry">
            {formatExpiry(stateInfo.meta.expiresAtMs)}
          </span>
        ) : null}
      </div>

      {stateInfo.status === NOTIFICATION_STATES.PERMISSION_DENIED && (
        <p className="notif-guidance" role="note">
          To re-enable notifications, open your browser&apos;s Site Settings for this
          page and change Notifications from Block to Allow, then reload.
        </p>
      )}

      {stateInfo.capabilities?.ios && !isStandalone && (
        <p className="notif-guidance" role="note">
          <strong>iPhone / iPad Installation:</strong> Tap the Share button in Safari,
          choose <em>Add to Home Screen</em>, and launch ZeroVis from your Home Screen
          before enabling push notifications.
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

      <div className="notif-actions">
        {!isActive && !needsRecovery && (
          <button
            type="button"
            className="notif-btn notif-btn-primary"
            onClick={() => void handleEnable()}
            disabled={
              busy ||
              !capSupported ||
              !backendEnabled ||
              stateInfo.status === NOTIFICATION_STATES.PERMISSION_DENIED
            }
          >
            {busy ? "Working..." : "Enable Notifications"}
          </button>
        )}

        {isActive && (
          <>
            <button
              type="button"
              className="notif-btn notif-btn-primary"
              onClick={() => void handleUpdate()}
              disabled={busy}
            >
              {busy ? "Updating..." : "Save Preferences & Renew"}
            </button>
            <button
              type="button"
              className="notif-btn notif-btn-secondary"
              onClick={() => void handleDisable()}
              disabled={busy}
            >
              Disable Notifications
            </button>
          </>
        )}

        {needsRecovery && (
          <>
            <button
              type="button"
              className="notif-btn notif-btn-warn"
              onClick={() => void handleRecover()}
              disabled={busy || !capSupported || !backendEnabled}
            >
              {busy ? "Recovering..." : "Recover Notifications"}
            </button>
            <button
              type="button"
              className="notif-btn notif-btn-secondary"
              onClick={() => void handleDisable()}
              disabled={busy}
            >
              Disable Notifications
            </button>
          </>
        )}

        {installPromptEvent && !isStandalone && (
          <button
            type="button"
            className="notif-btn notif-btn-outline"
            onClick={() => void handleInstallPwa()}
            disabled={busy}
          >
            Install ZeroVis App
          </button>
        )}

        {import.meta.env.DEV && (
          <button
            type="button"
            className="notif-btn notif-btn-outline"
            onClick={() => void handleLocalDemo()}
            disabled={busy}
          >
            Test Local Notification (Dev)
          </button>
        )}
      </div>
    </section>
  );
}
