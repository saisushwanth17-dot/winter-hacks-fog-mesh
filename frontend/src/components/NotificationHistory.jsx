import { useState } from "react";
import { getCategoryLabel, getSeverityBadgeLabel } from "../services/settingsStore";

export default function NotificationHistory({
  records = [],
  onClearHistory,
  confirmClear = false,
  embedded = false,
  title = "Notification History",
}) {
  const [confirming, setConfirming] = useState(false);

  const handleClearClick = () => {
    if (confirmClear) {
      setConfirming(true);
    } else {
      onClearHistory?.();
    }
  };

  const handleConfirmClear = async () => {
    await onClearHistory?.();
    setConfirming(false);
  };

  const listMarkup =
    records.length === 0 ? (
      <div className={embedded ? "settings-empty" : "notif-history-empty"} role="status">
        No notifications have been recorded on this browser yet.
      </div>
    ) : (
      <ul className="notif-history-list" aria-label="Received notification history">
        {records.map((item) => {
          const sevLabel = getSeverityBadgeLabel(item.severity);
          const isCritical = sevLabel === "CRITICAL";
          const isHigh = sevLabel === "HIGH";
          const isRemote = item.source === "remote";
          const ts = item.receivedAtMs || item.occurredAtMs;
          return (
            <li
              key={item.eventId}
              className={`notif-history-item ${
                isCritical ? "hist-critical" : "hist-advisory"
              }`}
            >
              <div className="notif-history-top">
                <span
                  className={`notif-sev-pill ${
                    isCritical
                      ? "sev-critical"
                      : isHigh
                        ? "sev-high"
                        : "sev-patchy"
                  }`}
                >
                  {isCritical
                    ? "CRITICAL · PILEUP RISK"
                    : isHigh
                      ? "HIGH"
                      : "ADVISORY · PATCHY FOG"}
                </span>
                <span className="notif-history-meta">
                  {getCategoryLabel(item.category)} &middot;{" "}
                  <span
                    className={`settings-source-pill ${
                      isRemote ? "is-remote" : "is-local"
                    }`}
                  >
                    {isRemote ? "Remote Push" : "Local Alert"}
                  </span>{" "}
                  &middot; {ts ? new Date(ts).toLocaleString() : "Unknown time"}
                </span>
              </div>
              <strong className="notif-history-title">{item.title}</strong>
              <p className="notif-history-body">{item.body}</p>
              <span className="notif-history-tag">
                {isRemote ? "Remote Push Notification" : "Local Browser Alert"}
              </span>
            </li>
          );
        })}
      </ul>
    );

  if (embedded) {
    return (
      <div className="notif-history-embedded" aria-label={title}>
        <div className="settings-group-head">
          <div>
            <h3>6. {title}</h3>
            <p className="settings-row-desc">
              Recent alerts stored on this device — not live road conditions. Locally
              generated alerts are marked separately from remote push notifications.
            </p>
          </div>
          {records.length > 0 && !confirming && (
            <button
              type="button"
              className="settings-btn settings-btn-danger-ghost"
              onClick={handleClearClick}
            >
              Clear History
            </button>
          )}
        </div>

        {confirming && (
          <div
            className="settings-confirm-bar"
            role="alertdialog"
            aria-label="Confirm clear notification history"
          >
            <span>Clear all saved notification history on this device?</span>
            <div className="settings-inline-actions">
              <button
                type="button"
                className="settings-btn settings-btn-danger"
                onClick={() => void handleConfirmClear()}
              >
                Confirm Clear
              </button>
              <button
                type="button"
                className="settings-btn settings-btn-ghost"
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {listMarkup}
      </div>
    );
  }

  return (
    <section
      className="panel notif-panel"
      aria-labelledby="zerovis-history-heading"
    >
      <div className="section-heading">
        <div>
          <span className="section-kicker">ALERT LOG (MAX 25)</span>
          <h2 id="zerovis-history-heading">{title}</h2>
        </div>
        {records.length > 0 && !confirming && (
          <button
            type="button"
            className="notif-btn notif-btn-secondary notif-btn-sm"
            onClick={handleClearClick}
          >
            Clear History
          </button>
        )}
      </div>

      <p className="notif-disclaimer">
        Recent alerts stored on this device — not live road conditions. Locally
        generated alerts are marked separately from remote push notifications.
      </p>

      {confirming && (
        <div
          className="settings-confirm-bar"
          role="alertdialog"
          aria-label="Confirm clear notification history"
        >
          <span>Clear all saved notification history on this device?</span>
          <div className="settings-inline-actions">
            <button
              type="button"
              className="settings-btn settings-btn-danger"
              onClick={() => void handleConfirmClear()}
            >
              Confirm Clear
            </button>
            <button
              type="button"
              className="settings-btn settings-btn-ghost"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {listMarkup}
    </section>
  );
}
