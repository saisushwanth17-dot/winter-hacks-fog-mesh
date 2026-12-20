import { useEffect, useRef, useState } from "react";
import {
  SUPPORTED_CORRIDORS,
  enableLocalNotifications,
  reconcileNotificationState,
  sendLocalTestNotification,
} from "../services/pushNotificationService";
import NotificationHistory from "./NotificationHistory";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  EMERGENCY_TRIGGERS,
  NOTIFICATION_CATEGORIES,
  SEVERITY_LEVELS,
  VEHICLE_TYPES,
  formatDistance,
  formatTemperature,
  getVehicleDimensionHint,
  validatePhoneNumber,
} from "../services/settingsStore";
import {
  formatVoiceDiagnosticMessage,
  getLocalPollyMp3Url,
  getSharedAudioManager,
} from "../services/voiceHudService";

const CATEGORIES = [
  { id: "notifications", label: "Notifications & Alerts" },
  { id: "contacts", label: "Emergency Contacts" },
  { id: "profile", label: "Driver & Vehicle" },
  { id: "assistance", label: "Driver Assistance" },
  { id: "privacy", label: "Location & Privacy" },
  { id: "app", label: "App Preferences" },
];

const DEFAULT_TRIGGERS = {
  pileup: true,
  fog: false,
  stoppedVehicle: false,
  roadBlockage: true,
};

function ToggleRow({ id, label, description, checked, disabled = false, onChange }) {
  return (
    <div className={`settings-row ${disabled ? "is-disabled" : ""}`}>
      <div className="settings-row-copy">
        <label htmlFor={id} className="settings-row-label">
          {label}
        </label>
        {description && <p className="settings-row-desc">{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        className={`settings-switch ${checked ? "is-on" : ""}`}
        onClick={() => onChange(!checked)}
      >
        <span className="settings-switch-thumb" aria-hidden="true" />
      </button>
    </div>
  );
}

export default function SettingsView({
  settings,
  onUpdateSettings,
  onResetSettings,
  onClearTripData,
  gpsState,
  notificationHistory = [],
  onHistoryUpdated,
  onClearHistory,
  installPromptEvent,
  isStandalone,
  onClearInstallPrompt,
  notificationService = null,
}) {
  const [activeCategory, setActiveCategory] = useState("notifications");
  const [feedback, setFeedback] = useState({ tone: "", text: "" });
  const feedbackTimerRef = useRef(null);

  // Live browser notification permission status (location state comes from useDriverGps)
  const [notifPermState, setNotifPermState] = useState({
    supported: true,
    permission: "default",
    busy: false,
  });
  const [locationBusy, setLocationBusy] = useState(false);
  const [showLocationHelp, setShowLocationHelp] = useState(false);

  // Emergency contact editor & inline confirmations
  const [editingSlot, setEditingSlot] = useState(null); // "primary" | "secondary" | null
  const [contactDraft, setContactDraft] = useState({
    name: "",
    phone: "",
    triggers: { ...DEFAULT_TRIGGERS },
  });
  const [contactError, setContactError] = useState("");
  const [contactTestNote, setContactTestNote] = useState({ slot: null, text: "" });
  const [confirmRemoveSlot, setConfirmRemoveSlot] = useState(null);
  const [confirmClearTrips, setConfirmClearTrips] = useState(false);
  const [confirmResetNotifs, setConfirmResetNotifs] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);

  const [previewPlaying, setPreviewPlaying] = useState(false);

  const showFeedback = (text, tone = "success") => {
    setFeedback({ tone, text });
    if (feedbackTimerRef.current) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback({ tone: "", text: "" });
    }, 3200);
  };

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
    };
  }, []);

  // Reconcile browser notification permission cleanly (without prompting)
  useEffect(() => {
    let active = true;
    const ops = notificationService || { reconcileNotificationState };
    ops
      .reconcileNotificationState()
      .then((res) => {
        if (!active) return;
        const supported = Boolean(
          res.local ? res.local.supported : res.capabilities?.localSupported ?? res.capabilities?.supported
        );
        const permission = res.local?.permission || res.capabilities?.permission || "default";
        setNotifPermState({ supported, permission, busy: false });
      })
      .catch(() => {
        if (!active) return;
        const supported =
          typeof window !== "undefined" &&
          typeof Notification !== "undefined" &&
          Boolean(window.isSecureContext || window.location?.hostname === "localhost");
        setNotifPermState({
          supported,
          permission: supported ? Notification.permission : "unsupported",
          busy: false,
        });
      });
    return () => {
      active = false;
    };
  }, [notificationService]);

  const resolvedLocationPerm = (() => {
    if (gpsState?.permissionState) return gpsState.permissionState;
    if (gpsState?.gpsStatus === "LIVE") return "granted";
    if (gpsState?.gpsStatus === "DENIED") return "denied";
    if (gpsState?.gpsStatus === "UNSUPPORTED") return "unavailable";
    return "prompt";
  })();

  const showHelpPanel = resolvedLocationPerm === "denied" && showLocationHelp;

  const locationDisplay = (() => {
    switch (resolvedLocationPerm) {
      case "granted":
        return {
          badge: "ACTIVE",
          tone: "is-on",
          copy: "Location access is enabled.",
        };
      case "denied":
        return {
          badge: "BLOCKED",
          tone: "is-warn",
          copy: "Location access is currently blocked for ZeroVis.",
        };
      case "unavailable":
        return {
          badge: "UNAVAILABLE",
          tone: "is-warn",
          copy: "Location services are currently unavailable in this browser.",
        };
      default:
        return {
          badge: "NOT REQUESTED",
          tone: "is-off",
          copy: "Location access has not been enabled yet.",
        };
    }
  })();

  const handleEnableLocation = async () => {
    if (resolvedLocationPerm === "denied") {
      setShowLocationHelp(true);
      return;
    }
    if (typeof gpsState?.requestLocationAccess !== "function") {
      showFeedback("Location services are unavailable in this browser.", "warn");
      return;
    }
    setLocationBusy(true);
    try {
      const result = await gpsState.requestLocationAccess();
      if (result?.status === "granted") {
        setShowLocationHelp(false);
        if (settings.privacy.locationAccessMode === "off") {
          updateSection("privacy", { locationAccessMode: "while_using" }, "");
        }
        showFeedback("Location access is enabled.", "success");
      } else if (result?.status === "denied") {
        setShowLocationHelp(true);
        showFeedback("Location access is currently blocked for ZeroVis.", "warn");
      } else if (result?.reason === "insecure") {
        showFeedback(
          "Open ZeroVis over a secure HTTPS connection to use location services.",
          "warn"
        );
      } else {
        showFeedback(
          "Location services are currently unavailable. Please try again shortly.",
          "warn"
        );
      }
    } finally {
      setLocationBusy(false);
    }
  };

  const handleCheckLocationPermission = async () => {
    if (typeof gpsState?.recheckPermission !== "function") {
      showFeedback(
        "Unable to check permission automatically in this browser. Refresh the page after updating site settings.",
        "info"
      );
      return;
    }
    setLocationBusy(true);
    try {
      const result = await gpsState.recheckPermission();
      if (result?.unsupportedPermissionsApi) {
        showFeedback(
          "Unable to check permission automatically in this browser. Refresh the page after updating site settings.",
          "info"
        );
        return;
      }
      if (result?.status === "granted") {
        setShowLocationHelp(false);
        showFeedback("Location access is enabled.", "success");
      } else if (result?.status === "denied") {
        showFeedback(
          "Location access is still blocked in your browser settings.",
          "warn"
        );
      } else if (result?.status === "unavailable") {
        showFeedback(
          "Location services are currently unavailable in this browser.",
          "warn"
        );
      } else {
        setShowLocationHelp(false);
        showFeedback("Location access has not been enabled yet.", "info");
      }
    } catch {
      showFeedback(
        "Unable to check permission automatically in this browser. Refresh the page after updating site settings.",
        "info"
      );
    } finally {
      setLocationBusy(false);
    }
  };

  const updateSection = (section, patch, message = "Settings saved.") => {
    onUpdateSettings((prev) => ({
      ...prev,
      [section]: {
        ...prev[section],
        ...patch,
      },
    }));
    if (message) showFeedback(message, "success");
  };

  const handleEnableBrowserPermission = async () => {
    const ops = notificationService || { enableLocalNotifications };
    setNotifPermState((prev) => ({ ...prev, busy: true }));
    try {
      await ops.enableLocalNotifications();
      setNotifPermState((prev) => ({ ...prev, permission: "granted" }));
      showFeedback("Browser notifications enabled on this device.", "success");
    } catch (err) {
      const msg = String(err?.message || "");
      if (/blocked|denied/i.test(msg)) {
        setNotifPermState((prev) => ({ ...prev, permission: "denied" }));
        showFeedback(
          "Allow notifications for ZeroVis in your browser settings and reload the page.",
          "warn"
        );
      } else if (/dismissed/i.test(msg)) {
        showFeedback(
          "Allow notifications when prompted to receive alerts on this device.",
          "warn"
        );
      } else {
        showFeedback("Could not enable browser notifications right now.", "warn");
      }
    } finally {
      setNotifPermState((prev) => ({ ...prev, busy: false }));
    }
  };

  const handleTestBrowserNotification = async () => {
    const ops = notificationService || {
      enableLocalNotifications,
      sendLocalTestNotification,
    };
    setNotifPermState((prev) => ({ ...prev, busy: true }));
    try {
      if (notifPermState.permission !== "granted") {
        await ops.enableLocalNotifications();
        setNotifPermState((prev) => ({ ...prev, permission: "granted" }));
      }
      const firstEnabledCategory =
        NOTIFICATION_CATEGORIES.find((c) => settings.notifications[c.key] !== false)?.id ||
        "fog";
      const res = await ops.sendLocalTestNotification({
        corridorId: settings.notifications.corridorId,
        language: settings.assistance.language === "HI" ? "hi-IN" : "en-IN",
        severity: settings.notifications.severityThreshold,
        category: firstEnabledCategory,
        notifications: settings.notifications,
      });
      if (res?.history && typeof onHistoryUpdated === "function") {
        onHistoryUpdated(res.history);
      }
      showFeedback("Test notification sent to this device.", "success");
    } catch (err) {
      const msg = String(err?.message || "");
      if (/blocked|denied/i.test(msg)) {
        setNotifPermState((prev) => ({ ...prev, permission: "denied" }));
        showFeedback(
          "Allow notifications for ZeroVis in your browser settings and reload the page.",
          "warn"
        );
      } else if (/dismissed/i.test(msg)) {
        showFeedback(
          "Allow notifications when prompted to receive alerts on this device.",
          "warn"
        );
      } else if (/turned off|enable notifications first/i.test(msg)) {
        showFeedback(
          "Turn on Enable Notifications first to send a test alert.",
          "warn"
        );
      } else {
        showFeedback("Could not send a test notification right now.", "warn");
      }
    } finally {
      setNotifPermState((prev) => ({ ...prev, busy: false }));
    }
  };

  const handleInstallPwa = async () => {
    if (isStandalone) {
      showFeedback("ZeroVis is already installed on this device.", "success");
      return;
    }
    if (installPromptEvent && typeof installPromptEvent.prompt === "function") {
      try {
        await installPromptEvent.prompt();
        onClearInstallPrompt?.();
        return;
      } catch {
        return;
      }
    }
    showFeedback(
      "Use your browser menu and choose Install app or Add to Home Screen.",
      "info"
    );
  };

  const handlePreviewVoice = () => {
    const manager = getSharedAudioManager();
    manager.unlockAudio();
    if (settings.assistance.volume <= 0.005) {
      showFeedback("Increase Alert volume above 0% to preview audio.", "warn");
      return;
    }
    const lang = settings.assistance.language === "HI" ? "HI" : "EN";
    const audioUrl = getLocalPollyMp3Url(lang);
    manager.stopAll();
    manager.enqueue({
      audioUrl,
      language: lang,
      risk: "PATCHY_FOG",
      volume: settings.assistance.volume,
      soundEnabled: settings.notifications.soundEnabled,
      manual: true,
      allowDuplicate: true,
      onStateChange: setPreviewPlaying,
      onError: (code) => {
        showFeedback(
          code === "unavailable"
            ? `Could not play ${audioUrl}.`
            : formatVoiceDiagnosticMessage(code, lang, code),
          "warn"
        );
      },
    });
  };

  // Emergency contact editor actions
  const openContactEditor = (slot) => {
    const existing = settings.emergencyContacts[slot];
    setEditingSlot(slot);
    setContactError("");
    setConfirmRemoveSlot(null);
    setContactTestNote({ slot: null, text: "" });
    setContactDraft(
      existing
        ? {
            name: existing.name,
            phone: existing.phone,
            triggers: { ...DEFAULT_TRIGGERS, ...existing.triggers },
          }
        : {
            name: "",
            phone: "",
            triggers: { ...DEFAULT_TRIGGERS },
          }
    );
  };

  const handleSaveContact = (e) => {
    e.preventDefault();
    const trimmedName = contactDraft.name.trim();
    if (!trimmedName) {
      setContactError("Enter a contact name.");
      return;
    }
    const phoneCheck = validatePhoneNumber(contactDraft.phone);
    if (!phoneCheck.valid) {
      setContactError(phoneCheck.error);
      return;
    }
    updateSection(
      "emergencyContacts",
      {
        [editingSlot]: {
          name: trimmedName,
          phone: phoneCheck.normalized,
          triggers: { ...contactDraft.triggers },
        },
      },
      editingSlot === "primary"
        ? "Primary contact saved locally."
        : "Secondary contact saved locally."
    );
    setEditingSlot(null);
    setContactError("");
  };

  const handleConfirmRemoveContact = (slot) => {
    updateSection(
      "emergencyContacts",
      { [slot]: null },
      slot === "primary" ? "Primary contact removed." : "Secondary contact removed."
    );
    setConfirmRemoveSlot(null);
    setContactTestNote({ slot: null, text: "" });
  };

  const handleTestContactDetails = (slot) => {
    const contact = settings.emergencyContacts[slot];
    if (!contact) return;
    const phoneCheck = validatePhoneNumber(contact.phone);
    if (!contact.name.trim() || !phoneCheck.valid) {
      setContactTestNote({
        slot,
        text: phoneCheck.error || "Please add a valid name and phone number first.",
      });
      return;
    }
    const enabledTriggers = EMERGENCY_TRIGGERS.filter(
      (t) => contact.triggers?.[t.id]
    ).map((t) => t.label);
    const triggerSummary =
      enabledTriggers.length > 0
        ? enabledTriggers.join(", ")
        : "No alert situations selected";
    setContactTestNote({
      slot,
      text: `Details verified locally for ${contact.name} (${phoneCheck.normalized}). Selected situations: ${triggerSummary}. Automatic SMS or call delivery is not yet available — no message was sent.`,
    });
  };

  const notifAlertsDisabled = !settings.notifications.masterEnabled;
  const showDimensions = getVehicleDimensionHint(settings.profile.vehicleType);
  const volumePct = Math.round(settings.assistance.volume * 100);

  const renderContactSlot = (slot, title, hint) => {
    const contact = settings.emergencyContacts[slot];
    const isEditing = editingSlot === slot;
    const isConfirmingRemove = confirmRemoveSlot === slot;

    return (
      <div className="settings-group" key={slot}>
        <div className="settings-group-head">
          <div>
            <h3>{title}</h3>
            <p className="settings-row-desc">{hint}</p>
          </div>
          {!isEditing && (
            <button
              type="button"
              className="settings-btn settings-btn-ghost"
              onClick={() => openContactEditor(slot)}
            >
              {contact ? "Edit" : "Add Contact"}
            </button>
          )}
        </div>

        {isEditing ? (
          <form className="settings-contact-form" onSubmit={handleSaveContact}>
            <div className="settings-form-row">
              <div className="settings-field">
                <label htmlFor={`contact-${slot}-name`}>Contact name</label>
                <input
                  id={`contact-${slot}-name`}
                  type="text"
                  value={contactDraft.name}
                  onChange={(e) =>
                    setContactDraft((prev) => ({ ...prev, name: e.target.value }))
                  }
                  placeholder="Full name"
                  maxLength={80}
                />
              </div>
              <div className="settings-field">
                <label htmlFor={`contact-${slot}-phone`}>Phone number</label>
                <input
                  id={`contact-${slot}-phone`}
                  type="tel"
                  value={contactDraft.phone}
                  onChange={(e) => {
                    setContactDraft((prev) => ({ ...prev, phone: e.target.value }));
                    if (contactError) setContactError("");
                  }}
                  placeholder="+91 98765 43210"
                  maxLength={28}
                />
              </div>
            </div>

            <fieldset className="settings-trigger-group">
              <legend>Notify this contact for</legend>
              {EMERGENCY_TRIGGERS.map((trigger) => (
                <label key={trigger.id} className="settings-checkbox">
                  <input
                    type="checkbox"
                    checked={Boolean(contactDraft.triggers[trigger.id])}
                    onChange={(e) =>
                      setContactDraft((prev) => ({
                        ...prev,
                        triggers: {
                          ...prev.triggers,
                          [trigger.id]: e.target.checked,
                        },
                      }))
                    }
                  />
                  <span>{trigger.label}</span>
                </label>
              ))}
            </fieldset>

            {contactError && (
              <p className="notif-error" role="alert">
                {contactError}
              </p>
            )}

            <div className="settings-inline-actions">
              <button type="submit" className="settings-btn settings-btn-sage">
                Save Contact
              </button>
              <button
                type="button"
                className="settings-btn settings-btn-ghost"
                onClick={() => {
                  setEditingSlot(null);
                  setContactError("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : contact ? (
          <div className="settings-contact-summary">
            <div className="settings-contact-info">
              <strong>{contact.name}</strong>
              <span>{contact.phone}</span>
              <small>
                Triggers:{" "}
                {EMERGENCY_TRIGGERS.filter((t) => contact.triggers?.[t.id])
                  .map((t) => t.label)
                  .join(" · ") || "None selected"}
              </small>
            </div>

            <div className="settings-inline-actions">
              <button
                type="button"
                className="settings-btn settings-btn-ghost"
                onClick={() => handleTestContactDetails(slot)}
              >
                Test Contact Details
              </button>
              <button
                type="button"
                className="settings-btn settings-btn-danger-ghost"
                onClick={() => setConfirmRemoveSlot(slot)}
              >
                Remove
              </button>
            </div>

            {isConfirmingRemove && (
              <div className="settings-confirm-bar" role="alertdialog" aria-label={`Confirm remove ${contact.name}`}>
                <span>Remove {contact.name} from emergency contacts?</span>
                <div className="settings-inline-actions">
                  <button
                    type="button"
                    className="settings-btn settings-btn-danger"
                    onClick={() => handleConfirmRemoveContact(slot)}
                  >
                    Confirm Remove
                  </button>
                  <button
                    type="button"
                    className="settings-btn settings-btn-ghost"
                    onClick={() => setConfirmRemoveSlot(null)}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {contactTestNote.slot === slot && contactTestNote.text && (
              <p className="settings-note" role="status">
                {contactTestNote.text}
              </p>
            )}
          </div>
        ) : (
          <p className="settings-empty">No {slot} contact added yet.</p>
        )}
      </div>
    );
  };

  return (
    <div className="settings-shell view-enter">
      <header className="settings-header">
        <div>
          <span className="settings-kicker">SAFETY CENTRE</span>
          <h1>Settings</h1>
          <p className="settings-subtitle">
            Manage safety alerts, emergency contacts, driver assistance, privacy, and app preferences.
          </p>
        </div>
        {feedback.text && (
          <span className={`settings-feedback tone-${feedback.tone}`} role="status">
            {feedback.text}
          </span>
        )}
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings categories">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`settings-nav-btn ${activeCategory === cat.id ? "active" : ""}`}
              aria-current={activeCategory === cat.id ? "page" : undefined}
              onClick={() => setActiveCategory(cat.id)}
            >
              {cat.label}
            </button>
          ))}
        </nav>

        <div className="settings-content" key={activeCategory}>
          {activeCategory === "notifications" && (
            <section className="settings-section" aria-labelledby="settings-notif-title">
              <div className="settings-section-head">
                <div>
                  <h2 id="settings-notif-title">Notifications &amp; Alerts</h2>
                  <p>
                    Choose exactly which safety alerts reach your device, when they play,
                    and manage alert history.
                  </p>
                </div>
                <span
                  className={`notif-state-pill ${
                    notifPermState.supported && notifPermState.permission === "granted"
                      ? "is-on"
                      : "is-off"
                  }`}
                >
                  <i aria-hidden="true" />
                  <span>
                    Browser notifications:{" "}
                    {notifPermState.supported && notifPermState.permission === "granted"
                      ? "ON"
                      : "OFF"}
                  </span>
                </span>
              </div>

              {/* 1. General Notifications */}
              <div className="settings-group">
                <h3>1. General Notifications</h3>
                <ToggleRow
                  id="set-notif-master"
                  label="Enable Notifications"
                  description="Allow optional browser notifications based on your selections below. Turning this off preserves your individual choices."
                  checked={settings.notifications.masterEnabled}
                  onChange={(val) => updateSection("notifications", { masterEnabled: val })}
                />

                <div className="settings-field">
                  <label htmlFor="set-notif-corridor">Default corridor</label>
                  <select
                    id="set-notif-corridor"
                    value={settings.notifications.corridorId}
                    onChange={(e) =>
                      updateSection("notifications", { corridorId: e.target.value })
                    }
                  >
                    {SUPPORTED_CORRIDORS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                {!notifPermState.supported && (
                  <p className="settings-note" role="note">
                    Your browser doesn&apos;t support device notifications in this session.
                  </p>
                )}
                {notifPermState.supported && notifPermState.permission === "denied" && (
                  <p className="settings-note" role="note">
                    To turn on alerts, allow notifications for ZeroVis in your browser
                    settings and reload the page.
                  </p>
                )}

                <div className="settings-inline-actions">
                  {notifPermState.supported && notifPermState.permission === "default" && (
                    <button
                      type="button"
                      className="settings-btn settings-btn-ghost"
                      disabled={notifPermState.busy}
                      onClick={() => void handleEnableBrowserPermission()}
                    >
                      Enable Browser Alerts
                    </button>
                  )}
                  <button
                    type="button"
                    className="settings-btn settings-btn-sage"
                    disabled={
                      notifPermState.busy ||
                      !notifPermState.supported ||
                      notifPermState.permission === "denied" ||
                      notifAlertsDisabled
                    }
                    onClick={() => void handleTestBrowserNotification()}
                  >
                    {notifPermState.busy ? "Sending..." : "Test Local Notification"}
                  </button>
                  <button
                    type="button"
                    className="settings-btn settings-btn-ghost"
                    disabled={isStandalone}
                    onClick={() => void handleInstallPwa()}
                  >
                    {isStandalone ? "ZeroVis Installed" : "Install ZeroVis"}
                  </button>
                </div>
              </div>

              {/* 2. Alert Categories */}
              <div className="settings-group">
                <div className="settings-group-head">
                  <div>
                    <h3>2. Alert Categories</h3>
                    <p className="settings-row-desc">
                      {notifAlertsDisabled
                        ? "Enable Notifications is OFF. Your selections below are saved and will apply again when you turn notifications back ON."
                        : "Independently choose which safety situations send notifications."}
                    </p>
                  </div>
                </div>

                {NOTIFICATION_CATEGORIES.map((cat) => (
                  <ToggleRow
                    key={cat.id}
                    id={`set-cat-${cat.id}`}
                    label={cat.label}
                    description={cat.description}
                    checked={Boolean(settings.notifications[cat.key])}
                    disabled={notifAlertsDisabled}
                    onChange={(val) => updateSection("notifications", { [cat.key]: val })}
                  />
                ))}
              </div>

              {/* 3. Alert Severity */}
              <div className="settings-group">
                <div>
                  <h3>3. Alert Severity</h3>
                  <p className="settings-row-desc">
                    Applies to optional browser notifications. Essential safety warnings
                    inside ZeroVis are never suppressed.
                  </p>
                </div>

                <div
                  className="settings-radio-list"
                  role="radiogroup"
                  aria-label="Alert severity threshold"
                >
                  {SEVERITY_LEVELS.map((level) => {
                    const selected = settings.notifications.severityThreshold === level.id;
                    return (
                      <label
                        key={level.id}
                        className={`settings-radio-item ${selected ? "is-selected" : ""} ${
                          notifAlertsDisabled ? "is-disabled" : ""
                        }`}
                      >
                        <input
                          type="radio"
                          name="notif-severity-threshold"
                          value={level.id}
                          checked={selected}
                          disabled={notifAlertsDisabled}
                          onChange={() =>
                            updateSection("notifications", { severityThreshold: level.id })
                          }
                        />
                        <div>
                          <strong>{level.label}</strong>
                          <span>{level.description}</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* 4. Sound & Voice */}
              <div className="settings-group">
                <h3>4. Sound &amp; Voice</h3>

                <ToggleRow
                  id="set-notif-sound"
                  label="Sound notifications"
                  description="Play a calm chime with eligible safety alerts."
                  checked={settings.notifications.soundEnabled}
                  onChange={(val) => updateSection("notifications", { soundEnabled: val })}
                />
                <ToggleRow
                  id="set-notif-voice"
                  label="Voice announcements"
                  description="Read safety alerts and speed guidance aloud while driving."
                  checked={settings.assistance.voiceGuidance}
                  onChange={(val) => updateSection("assistance", { voiceGuidance: val })}
                />
                <ToggleRow
                  id="set-notif-repeat"
                  label="Repeat important alerts"
                  description="Repeat urgent pile-up risk warnings while inside an active hazard zone."
                  checked={settings.assistance.repeatCritical}
                  onChange={(val) => updateSection("assistance", { repeatCritical: val })}
                />

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <span className="settings-row-label">
                      Preferred notification language
                    </span>
                    <p className="settings-row-desc">
                      Applied to local alert text and spoken guidance where supported.
                    </p>
                  </div>
                  <div
                    className="settings-segmented"
                    role="group"
                    aria-label="Preferred notification language"
                  >
                    <button
                      type="button"
                      className={settings.assistance.language === "EN" ? "active" : ""}
                      onClick={() => updateSection("assistance", { language: "EN" })}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      className={settings.assistance.language === "HI" ? "active" : ""}
                      onClick={() => updateSection("assistance", { language: "HI" })}
                    >
                      हिन्दी
                    </button>
                  </div>
                </div>
              </div>

              {/* 5. Quiet Mode */}
              <div className="settings-group">
                <h3>5. Quiet Mode</h3>
                <ToggleRow
                  id="set-notif-quiet"
                  label="Quiet mode for non-critical notifications"
                  description="Pause advisory browser notifications during your schedule. Critical pile-up risk warnings always come through."
                  checked={settings.notifications.quietModeEnabled}
                  disabled={notifAlertsDisabled}
                  onChange={(val) =>
                    updateSection("notifications", { quietModeEnabled: val })
                  }
                />

                {settings.notifications.quietModeEnabled && (
                  <div className="settings-form-row">
                    <div className="settings-field">
                      <label htmlFor="set-quiet-start">Quiet hours start</label>
                      <input
                        id="set-quiet-start"
                        type="time"
                        value={settings.notifications.quietStart}
                        disabled={notifAlertsDisabled}
                        onChange={(e) =>
                          updateSection("notifications", { quietStart: e.target.value })
                        }
                      />
                    </div>
                    <div className="settings-field">
                      <label htmlFor="set-quiet-end">Quiet hours end</label>
                      <input
                        id="set-quiet-end"
                        type="time"
                        value={settings.notifications.quietEnd}
                        disabled={notifAlertsDisabled}
                        onChange={(e) =>
                          updateSection("notifications", { quietEnd: e.target.value })
                        }
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* 6. Notification History (reuses canonical NotificationHistory component) */}
              <div className="settings-group">
                <NotificationHistory
                  records={notificationHistory}
                  title="Notification History"
                  embedded
                  confirmClear
                  onClearHistory={async () => {
                    await onClearHistory?.();
                    showFeedback("Notification history cleared.", "success");
                  }}
                />
              </div>

              {/* Reset Notification Preferences */}
              <div className="settings-group">
                <div className="settings-group-head">
                  <div>
                    <h3>Reset Notification Preferences</h3>
                    <p className="settings-row-desc">
                      Restore all notification categories, severity, sound, and quiet mode
                      settings to their defaults.
                    </p>
                  </div>
                  {!confirmResetNotifs && (
                    <button
                      type="button"
                      className="settings-btn settings-btn-ghost"
                      onClick={() => setConfirmResetNotifs(true)}
                    >
                      Reset to Defaults
                    </button>
                  )}
                </div>

                {confirmResetNotifs && (
                  <div
                    className="settings-confirm-bar"
                    role="alertdialog"
                    aria-label="Confirm reset notification preferences"
                  >
                    <span>Reset notification preferences to defaults?</span>
                    <div className="settings-inline-actions">
                      <button
                        type="button"
                        className="settings-btn settings-btn-danger"
                        onClick={() => {
                          updateSection(
                            "notifications",
                            { ...DEFAULT_NOTIFICATION_SETTINGS },
                            "Notification preferences reset to defaults."
                          );
                          setConfirmResetNotifs(false);
                        }}
                      >
                        Confirm Reset
                      </button>
                      <button
                        type="button"
                        className="settings-btn settings-btn-ghost"
                        onClick={() => setConfirmResetNotifs(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {activeCategory === "contacts" && (
            <section className="settings-section" aria-labelledby="settings-contacts-title">
              <div className="settings-section-head">
                <div>
                  <h2 id="settings-contacts-title">Emergency Contacts</h2>
                  <p>
                    Store trusted contacts on this device for quick reference during severe
                    expressway incidents.
                  </p>
                </div>
              </div>

              <div className="settings-note" role="note">
                <strong>Important:</strong> Emergency contacts are saved locally on this
                device only. Automatic SMS or phone-call delivery is not yet connected —
                always contact emergency services directly in an urgent situation.
              </div>

              {renderContactSlot(
                "primary",
                "Primary Contact",
                "Your main emergency contact for expressway travel."
              )}

              {renderContactSlot(
                "secondary",
                "Secondary Contact",
                "An optional backup contact stored locally."
              )}

              <div className="settings-group">
                <label className="settings-checkbox settings-consent">
                  <input
                    type="checkbox"
                    checked={settings.emergencyContacts.consentAccepted}
                    onChange={(e) =>
                      updateSection("emergencyContacts", {
                        consentAccepted: e.target.checked,
                      })
                    }
                  />
                  <span>
                    I understand these contact details are stored only in this browser on
                    my device and are not automatically messaged or uploaded.
                  </span>
                </label>
              </div>
            </section>
          )}

          {activeCategory === "profile" && (
            <section className="settings-section" aria-labelledby="settings-profile-title">
              <div className="settings-section-head">
                <div>
                  <h2 id="settings-profile-title">Driver &amp; Vehicle Profile</h2>
                  <p>
                    Optional details stored locally to personalize advisories and your
                    safety checklist.
                  </p>
                </div>
              </div>

              <div className="settings-group">
                <div className="settings-form-row">
                  <div className="settings-field">
                    <label htmlFor="set-driver-name">Driver name (optional)</label>
                    <input
                      id="set-driver-name"
                      type="text"
                      value={settings.profile.driverName}
                      onChange={(e) =>
                        updateSection("profile", { driverName: e.target.value }, "")
                      }
                      onBlur={() => showFeedback("Profile saved.")}
                      placeholder="Your name"
                      maxLength={80}
                    />
                  </div>

                  <div className="settings-field">
                    <label htmlFor="set-vehicle-type">Vehicle type</label>
                    <select
                      id="set-vehicle-type"
                      value={settings.profile.vehicleType}
                      onChange={(e) =>
                        updateSection("profile", { vehicleType: e.target.value })
                      }
                    >
                      {VEHICLE_TYPES.map((vt) => (
                        <option key={vt.id} value={vt.id}>
                          {vt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="settings-form-row">
                  <div className="settings-field">
                    <label htmlFor="set-vehicle-reg">
                      Vehicle registration (optional)
                    </label>
                    <input
                      id="set-vehicle-reg"
                      type="text"
                      value={settings.profile.registration}
                      onChange={(e) =>
                        updateSection(
                          "profile",
                          { registration: e.target.value.toUpperCase() },
                          ""
                        )
                      }
                      onBlur={() => showFeedback("Profile saved.")}
                      placeholder="UP 16 AB 1234"
                      maxLength={24}
                    />
                  </div>

                  <div className="settings-field">
                    <label htmlFor="set-profile-lang">Preferred language</label>
                    <select
                      id="set-profile-lang"
                      value={settings.assistance.language}
                      onChange={(e) =>
                        updateSection("assistance", { language: e.target.value })
                      }
                    >
                      <option value="EN">English (India)</option>
                      <option value="HI">हिन्दी (Hindi)</option>
                    </select>
                  </div>
                </div>
              </div>

              {showDimensions && (
                <div className="settings-group">
                  <div className="settings-group-head">
                    <div>
                      <h3>Vehicle Dimensions (optional)</h3>
                      <p className="settings-row-desc">
                        Helpful for heavy trucks, buses, and commercial vans navigating
                        fog lay-bys and overhead clearances.
                      </p>
                    </div>
                  </div>

                  <div className="settings-form-row settings-form-row-3">
                    <div className="settings-field">
                      <label htmlFor="set-dim-length">Length (m)</label>
                      <input
                        id="set-dim-length"
                        type="number"
                        min="0"
                        max="30"
                        step="0.1"
                        value={settings.profile.lengthMeters}
                        onChange={(e) =>
                          updateSection("profile", { lengthMeters: e.target.value }, "")
                        }
                        onBlur={() => showFeedback("Dimensions saved.")}
                        placeholder="e.g. 12.0"
                      />
                    </div>
                    <div className="settings-field">
                      <label htmlFor="set-dim-width">Width (m)</label>
                      <input
                        id="set-dim-width"
                        type="number"
                        min="0"
                        max="5"
                        step="0.1"
                        value={settings.profile.widthMeters}
                        onChange={(e) =>
                          updateSection("profile", { widthMeters: e.target.value }, "")
                        }
                        onBlur={() => showFeedback("Dimensions saved.")}
                        placeholder="e.g. 2.5"
                      />
                    </div>
                    <div className="settings-field">
                      <label htmlFor="set-dim-height">Height (m)</label>
                      <input
                        id="set-dim-height"
                        type="number"
                        min="0"
                        max="6"
                        step="0.1"
                        value={settings.profile.heightMeters}
                        onChange={(e) =>
                          updateSection("profile", { heightMeters: e.target.value }, "")
                        }
                        onBlur={() => showFeedback("Dimensions saved.")}
                        placeholder="e.g. 3.8"
                      />
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {activeCategory === "assistance" && (
            <section className="settings-section" aria-labelledby="settings-assist-title">
              <div className="settings-section-head">
                <div>
                  <h2 id="settings-assist-title">Driver Assistance</h2>
                  <p>
                    Tune hands-free voice guidance so you can keep your eyes on the road.
                  </p>
                </div>
              </div>

              <div className="settings-group">
                <ToggleRow
                  id="set-voice-guidance"
                  label="Voice guidance"
                  description="Read visibility warnings and recommended speeds aloud."
                  checked={settings.assistance.voiceGuidance}
                  onChange={(val) => updateSection("assistance", { voiceGuidance: val })}
                />

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <span className="settings-row-label">Voice language</span>
                    <p className="settings-row-desc">
                      Used across Co-Pilot, alerts, and the Demo &amp; AWS cockpit.
                    </p>
                  </div>
                  <div className="settings-segmented" role="group" aria-label="Voice language">
                    <button
                      type="button"
                      className={settings.assistance.language === "EN" ? "active" : ""}
                      onClick={() => updateSection("assistance", { language: "EN" })}
                    >
                      English
                    </button>
                    <button
                      type="button"
                      className={settings.assistance.language === "HI" ? "active" : ""}
                      onClick={() => updateSection("assistance", { language: "HI" })}
                    >
                      हिन्दी
                    </button>
                  </div>
                </div>

                <div className="settings-row settings-row-stack">
                  <div className="settings-row-copy">
                    <label htmlFor="set-alert-volume" className="settings-row-label">
                      Alert volume — {volumePct}%
                    </label>
                    <p className="settings-row-desc">
                      Applies to spoken guidance and alert chimes in ZeroVis.
                    </p>
                  </div>
                  <div className="settings-volume-control">
                    <input
                      id="set-alert-volume"
                      type="range"
                      min="0"
                      max="100"
                      step="5"
                      value={volumePct}
                      onChange={(e) =>
                        updateSection(
                          "assistance",
                          { volume: Number(e.target.value) / 100 },
                          ""
                        )
                      }
                    />
                    <button
                      type="button"
                      className="settings-btn settings-btn-ghost"
                      onClick={handlePreviewVoice}
                    >
                      {previewPlaying ? "Playing..." : "Preview Audio"}
                    </button>
                  </div>
                </div>

                <ToggleRow
                  id="set-repeat-critical"
                  label="Repeat critical warnings"
                  description="Repeat urgent pile-up risk warnings while inside a danger zone."
                  checked={settings.assistance.repeatCritical}
                  onChange={(val) =>
                    updateSection("assistance", { repeatCritical: val })
                  }
                />

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <label htmlFor="set-announcement-style" className="settings-row-label">
                      Announcement style
                    </label>
                    <p className="settings-row-desc">
                      Choose brief callouts or fuller distance and speed guidance.
                    </p>
                  </div>
                  <select
                    id="set-announcement-style"
                    className="settings-inline-select"
                    value={settings.assistance.announcementStyle}
                    onChange={(e) =>
                      updateSection("assistance", {
                        announcementStyle: e.target.value,
                      })
                    }
                  >
                    <option value="concise">Concise</option>
                    <option value="detailed">Detailed</option>
                  </select>
                </div>
              </div>
            </section>
          )}

          {activeCategory === "privacy" && (
            <section className="settings-section" aria-labelledby="settings-privacy-title">
              <div className="settings-section-head">
                <div>
                  <h2 id="settings-privacy-title">Location &amp; Privacy</h2>
                  <p>
                    Control how ZeroVis accesses your location and stores information on
                    this device.
                  </p>
                </div>
              </div>

              <div className="settings-group">
                <div className="settings-row">
                  <div className="settings-row-copy">
                    <span className="settings-row-label">Location permission</span>
                    <p className="settings-row-desc">{locationDisplay.copy}</p>
                    {resolvedLocationPerm === "granted" && gpsState?.position && (
                      <p className="settings-row-meta">
                        Current position ready
                        {typeof gpsState.position.accuracy === "number"
                          ? ` (±${Math.round(gpsState.position.accuracy)} m)`
                          : ""}
                      </p>
                    )}
                  </div>
                  <span
                    className={`notif-state-pill ${locationDisplay.tone}`}
                    role="status"
                  >
                    <i aria-hidden="true" />
                    <span>{locationDisplay.badge}</span>
                  </span>
                </div>

                <p className="settings-row-desc">
                  Your location is used to support live route guidance and location-aware
                  safety features.
                </p>

                {resolvedLocationPerm === "unavailable" && (
                  <p className="settings-note" role="note">
                    Location services are not available in this browser session. Open
                    ZeroVis in a supported browser over a secure connection to use live
                    GPS guidance.
                  </p>
                )}

                <div className="settings-inline-actions">
                  {resolvedLocationPerm === "granted" && (
                    <button
                      type="button"
                      className="settings-btn settings-btn-ghost"
                      disabled={locationBusy}
                      onClick={() => void handleCheckLocationPermission()}
                    >
                      {locationBusy ? "Checking..." : "Check Permission"}
                    </button>
                  )}

                  {resolvedLocationPerm === "prompt" && (
                    <button
                      type="button"
                      className="settings-btn settings-btn-sage"
                      disabled={locationBusy}
                      onClick={() => void handleEnableLocation()}
                    >
                      {locationBusy ? "Requesting..." : "Enable Location Access"}
                    </button>
                  )}

                  {resolvedLocationPerm === "denied" && (
                    <>
                      <button
                        type="button"
                        className="settings-btn settings-btn-ghost"
                        aria-expanded={showHelpPanel}
                        aria-controls="location-help-steps"
                        onClick={() => setShowLocationHelp((prev) => !prev)}
                      >
                        How to Enable Location
                      </button>
                      <button
                        type="button"
                        className="settings-btn settings-btn-sage"
                        disabled={locationBusy}
                        onClick={() => void handleCheckLocationPermission()}
                      >
                        {locationBusy ? "Checking..." : "Check Again"}
                      </button>
                    </>
                  )}

                  {resolvedLocationPerm === "unavailable" && (
                    <button
                      type="button"
                      className="settings-btn settings-btn-ghost"
                      disabled
                    >
                      Location Unavailable
                    </button>
                  )}
                </div>

                {showHelpPanel && (
                  <div
                    id="location-help-steps"
                    className="settings-steps-panel"
                    role="note"
                  >
                    <ol className="settings-steps">
                      <li>Open the browser&apos;s site settings for ZeroVis.</li>
                      <li>Change Location permission to Allow.</li>
                      <li>Return to ZeroVis and select Check Again.</li>
                    </ol>
                  </div>
                )}

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <label htmlFor="set-location-mode" className="settings-row-label">
                      Location access
                    </label>
                    <p className="settings-row-desc">
                      Decide when ZeroVis may request your device location.
                    </p>
                  </div>
                  <select
                    id="set-location-mode"
                    className="settings-inline-select"
                    value={settings.privacy.locationAccessMode}
                    onChange={(e) =>
                      updateSection("privacy", { locationAccessMode: e.target.value })
                    }
                  >
                    <option value="while_using">While using ZeroVis</option>
                    <option value="ask">Ask before using</option>
                    <option value="off">Off</option>
                  </select>
                </div>

                <ToggleRow
                  id="set-gps-sharing"
                  label="Contribute anonymous speed reports"
                  description="When turned off, your location stays on this device and is not shared to help detect road hazards."
                  checked={settings.privacy.gpsSharingEnabled}
                  onChange={(val) =>
                    updateSection("privacy", { gpsSharingEnabled: val })
                  }
                />
              </div>

              <div className="settings-group">
                <div className="settings-group-head">
                  <div>
                    <h3>Local Trip Information</h3>
                    <p className="settings-row-desc">
                      Clear your selected destination, route preview, and local alert
                      history stored in this browser. Your settings and contacts stay
                      saved.
                    </p>
                  </div>
                  {!confirmClearTrips && (
                    <button
                      type="button"
                      className="settings-btn settings-btn-danger-ghost"
                      onClick={() => setConfirmClearTrips(true)}
                    >
                      Clear Trip Data
                    </button>
                  )}
                </div>

                {confirmClearTrips && (
                  <div
                    className="settings-confirm-bar"
                    role="alertdialog"
                    aria-label="Confirm clear local trip information"
                  >
                    <span>Clear saved destination, route, and alert history?</span>
                    <div className="settings-inline-actions">
                      <button
                        type="button"
                        className="settings-btn settings-btn-danger"
                        onClick={async () => {
                          await onClearTripData?.();
                          setConfirmClearTrips(false);
                          showFeedback("Local trip information cleared.", "success");
                        }}
                      >
                        Confirm Clear
                      </button>
                      <button
                        type="button"
                        className="settings-btn settings-btn-ghost"
                        onClick={() => setConfirmClearTrips(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="settings-note" role="note">
                <strong>Emergency-contact privacy:</strong> Names, phone numbers, and
                trigger preferences stay exclusively in this browser&apos;s local storage
                and are never sent to external services.
              </div>
            </section>
          )}

          {activeCategory === "app" && (
            <section className="settings-section" aria-labelledby="settings-app-title">
              <div className="settings-section-head">
                <div>
                  <h2 id="settings-app-title">App Preferences</h2>
                  <p>
                    Customize appearance, measurement units, motion comfort, and reset
                    options.
                  </p>
                </div>
              </div>

              <div className="settings-group">
                <div className="settings-row">
                  <div className="settings-row-copy">
                    <span className="settings-row-label">Appearance</span>
                    <p className="settings-row-desc">
                      Switch between calm dark night mode and high-clarity daylight mode.
                    </p>
                  </div>
                  <div className="settings-segmented" role="group" aria-label="Appearance theme">
                    <button
                      type="button"
                      className={settings.app.theme === "dark" ? "active" : ""}
                      onClick={() => updateSection("app", { theme: "dark" })}
                    >
                      Dark
                    </button>
                    <button
                      type="button"
                      className={settings.app.theme === "light" ? "active" : ""}
                      onClick={() => updateSection("app", { theme: "light" })}
                    >
                      Light
                    </button>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <span className="settings-row-label">Distance units</span>
                    <p className="settings-row-desc">
                      Preview: {formatDistance(42.5, settings.app.distanceUnit)}
                    </p>
                  </div>
                  <div className="settings-segmented" role="group" aria-label="Distance units">
                    <button
                      type="button"
                      className={settings.app.distanceUnit === "km" ? "active" : ""}
                      onClick={() => updateSection("app", { distanceUnit: "km" })}
                    >
                      km
                    </button>
                    <button
                      type="button"
                      className={settings.app.distanceUnit === "mi" ? "active" : ""}
                      onClick={() => updateSection("app", { distanceUnit: "mi" })}
                    >
                      mi
                    </button>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <span className="settings-row-label">Temperature units</span>
                    <p className="settings-row-desc">
                      Preview: {formatTemperature(8, settings.app.temperatureUnit)}
                    </p>
                  </div>
                  <div className="settings-segmented" role="group" aria-label="Temperature units">
                    <button
                      type="button"
                      className={settings.app.temperatureUnit === "C" ? "active" : ""}
                      onClick={() => updateSection("app", { temperatureUnit: "C" })}
                    >
                      °C
                    </button>
                    <button
                      type="button"
                      className={settings.app.temperatureUnit === "F" ? "active" : ""}
                      onClick={() => updateSection("app", { temperatureUnit: "F" })}
                    >
                      °F
                    </button>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-copy">
                    <label htmlFor="set-reduced-motion" className="settings-row-label">
                      Motion preference
                    </label>
                    <p className="settings-row-desc">
                      Reduce transitions and background wave movement across ZeroVis.
                    </p>
                  </div>
                  <select
                    id="set-reduced-motion"
                    className="settings-inline-select"
                    value={settings.app.reducedMotion}
                    onChange={(e) =>
                      updateSection("app", { reducedMotion: e.target.value })
                    }
                  >
                    <option value="system">Follow system</option>
                    <option value="reduce">Reduce motion</option>
                    <option value="normal">Full motion</option>
                  </select>
                </div>
              </div>

              <div className="settings-group">
                <div className="settings-group-head">
                  <div>
                    <h3>Reset Settings</h3>
                    <p className="settings-row-desc">
                      Restore all ZeroVis preferences, profile fields, and emergency
                      contacts to their defaults.
                    </p>
                  </div>
                  {!confirmResetAll && (
                    <button
                      type="button"
                      className="settings-btn settings-btn-danger-ghost"
                      onClick={() => setConfirmResetAll(true)}
                    >
                      Reset Settings
                    </button>
                  )}
                </div>

                {confirmResetAll && (
                  <div
                    className="settings-confirm-bar"
                    role="alertdialog"
                    aria-label="Confirm reset all settings"
                  >
                    <span>Reset all settings and remove saved contacts?</span>
                    <div className="settings-inline-actions">
                      <button
                        type="button"
                        className="settings-btn settings-btn-danger"
                        onClick={() => {
                          onResetSettings?.();
                          setConfirmResetAll(false);
                          setEditingSlot(null);
                          showFeedback("All settings reset to defaults.", "success");
                        }}
                      >
                        Confirm Reset
                      </button>
                      <button
                        type="button"
                        className="settings-btn settings-btn-ghost"
                        onClick={() => setConfirmResetAll(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="settings-group">
                <h3>About ZeroVis</h3>
                <p className="settings-row-desc">
                  ZeroVis is an audio-first expressway visibility and black-fog safety
                  co-pilot designed to help drivers anticipate low-visibility hazards and
                  make calmer travel decisions.
                </p>
                <p className="settings-about-meta">
                  Version 1.1 &middot; Team Impact Titans &middot; Preferences stored locally
                </p>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
