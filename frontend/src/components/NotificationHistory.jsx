export default function NotificationHistory({ records = [], onClearHistory }) {
  return (
    <section
      className="panel notif-panel"
      aria-labelledby="zerovis-history-heading"
    >
      <div className="section-heading">
        <div>
          <span className="section-kicker">LOCAL BROWSER LOG (MAX 25)</span>
          <h2 id="zerovis-history-heading">Notification History</h2>
        </div>
        {records.length > 0 && (
          <button
            type="button"
            className="notif-btn notif-btn-secondary notif-btn-sm"
            onClick={() => onClearHistory?.()}
          >
            Clear History
          </button>
        )}
      </div>

      <p className="notif-disclaimer">
        Historical simulation alerts stored locally on this device — not live road
        conditions.
      </p>

      {records.length === 0 ? (
        <div className="notif-history-empty" role="status">
          No simulation push notifications have been received on this browser yet.
        </div>
      ) : (
        <ul className="notif-history-list" aria-label="Received notification history">
          {records.map((item) => {
            const isCritical = item.severity === "PILEUP_RISK";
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
                      isCritical ? "sev-critical" : "sev-patchy"
                    }`}
                  >
                    {isCritical ? "CRITICAL · PILEUP RISK" : "ADVISORY · PATCHY FOG"}
                  </span>
                  <span className="notif-history-meta">
                    {item.corridorId} &middot; {item.language} &middot;{" "}
                    {ts ? new Date(ts).toLocaleString() : "Unknown time"}
                  </span>
                </div>
                <strong className="notif-history-title">{item.title}</strong>
                <p className="notif-history-body">{item.body}</p>
                <span className="notif-history-tag">
                  Historical Simulation Record
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
