import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import DriverAudioHud from "./components/DriverAudioHud";
import ExpresswaySimulator from "./components/ExpresswaySimulator";
import { RISK_LEVELS } from "./data/corridorConfig";
import {
  getCorridorState,
  getDefaultCorridorId,
  isApiConfigured,
  postVoiceAlert,
  resetCorridor,
} from "./services/corridorApiService";
import {
  adaptCorridorStateResponse,
  createEmptyLiveState,
  deriveLiveTransitionEvents,
} from "./services/corridorStateAdapter";

const LIVE_POLL_INTERVAL_MS = 3000;

function App() {
  const defaultCorridorId = getDefaultCorridorId();
  const [corridorId] = useState(defaultCorridorId);

  const [liveState, setLiveState] = useState(() =>
    createEmptyLiveState(defaultCorridorId)
  );
  const [apiStatus, setApiStatus] = useState(() =>
    isApiConfigured() ? "connecting" : "unconfigured"
  );
  const [apiError, setApiError] = useState(() =>
    isApiConfigured()
      ? null
      : "VITE_API_BASE_URL is not configured. Awaiting backend connection."
  );
  const [latencyMs, setLatencyMs] = useState(null);
  const [isResetting, setIsResetting] = useState(false);
  const [voiceRequestState, setVoiceRequestState] = useState("idle");
  const [voiceError, setVoiceError] = useState(null);

  const [armed, setArmed] = useState(false);
  const [language, setLanguage] = useState("EN");

  const eventSeqRef = useRef(1);
  const liveStateRef = useRef(liveState);
  liveStateRef.current = liveState;

  const [eventTimeline, setEventTimeline] = useState([]);

  const appendEvents = useCallback((newEvents) => {
    if (!newEvents.length) return;
    eventSeqRef.current += newEvents.length;
    setEventTimeline((prev) =>
      [...newEvents.slice().reverse(), ...prev].slice(0, 4)
    );
  }, []);

  const fetchLiveCorridorState = useCallback(
    async (signal) => {
      if (!isApiConfigured()) {
        setApiStatus("unconfigured");
        setApiError(
          "VITE_API_BASE_URL is not configured. Awaiting backend connection."
        );
        return;
      }

      try {
        const res = await getCorridorState(corridorId, { signal });
        const adapted = adaptCorridorStateResponse(
          res.data,
          corridorId,
          liveStateRef.current
        );
        const transitionEvents = deriveLiveTransitionEvents(
          liveStateRef.current,
          adapted,
          eventSeqRef.current
        );
        setLiveState(adapted);
        setLatencyMs(res.latencyMs);
        setApiStatus("connected");
        setApiError(null);
        if (transitionEvents.length > 0) {
          appendEvents(transitionEvents);
        }
      } catch (err) {
        if (err?.code === "ABORTED") return;
        setApiStatus("error");
        setApiError(err?.message || "Failed to fetch live corridor state.");
      }
    },
    [corridorId, appendEvents]
  );

  // Poll GET /corridor/{corridorId}/state when VITE_API_BASE_URL is configured
  useEffect(() => {
    if (!isApiConfigured()) return;
    const controller = new AbortController();
    fetchLiveCorridorState(controller.signal);

    const intervalId = window.setInterval(() => {
      fetchLiveCorridorState(controller.signal);
    }, LIVE_POLL_INTERVAL_MS);

    return () => {
      clearInterval(intervalId);
      controller.abort();
    };
  }, [fetchLiveCorridorState]);

  const handleSelectVehicle = (vehicleId) => {
    setLiveState((prev) => ({ ...prev, selectedVehicleId: vehicleId }));
  };

  const handleToggleArm = () => {
    setArmed((prev) => {
      const nextArmed = !prev;
      if (nextArmed) {
        setVoiceError(null);
        appendEvents([
          {
            id: `audio-${eventSeqRef.current}`,
            seq: eventSeqRef.current,
            type: "audio",
            title: "Audio advisory activated.",
            detail: `${language === "EN" ? "en-IN" : "hi-IN"} · ${liveStateRef.current.risk}`,
          },
        ]);
      } else {
        setVoiceRequestState("idle");
        setVoiceError(null);
      }
      return nextArmed;
    });
  };

  const handleRequestVoiceAlert = useCallback(
    async (payload) => {
      setVoiceRequestState("fetching");
      setVoiceError(null);
      try {
        const res = await postVoiceAlert({
          corridorId,
          ...payload,
        });
        setLatencyMs(res.latencyMs);
        setVoiceRequestState("playing");
        appendEvents([
          {
            id: `voice-${eventSeqRef.current}`,
            seq: eventSeqRef.current,
            type: "audio",
            title: "Audio advisory activated.",
            detail: `POST /voice/alert · ${payload.language || language}`,
          },
        ]);
        return res.data;
      } catch (err) {
        setVoiceRequestState("error");
        setVoiceError(err?.message || "POST /voice/alert failed.");
        throw err;
      }
    },
    [corridorId, language, appendEvents]
  );

  const handleResetCorridor = async () => {
    setIsResetting(true);
    setApiError(null);
    try {
      const res = await resetCorridor(corridorId);
      setLatencyMs(res.latencyMs);
      await fetchLiveCorridorState();
    } catch (err) {
      setApiStatus(isApiConfigured() ? "error" : "unconfigured");
      setApiError(err?.message || "POST /corridor/{id}/reset failed.");
    } finally {
      setIsResetting(false);
    }
  };

  const {
    risk,
    vehicles,
    visibilityMeters,
    recommendedSpeedKmh,
    activeGeohash,
  } = liveState;

  const riskInfo = RISK_LEVELS[risk] || RISK_LEVELS.CLEAR;
  const statusLabel = !liveState.hasLiveData
    ? "AWAITING API"
    : risk === "PILEUP_RISK"
      ? "PILE-UP RISK"
      : risk === "PATCHY_FOG"
        ? "PATCHY FOG"
        : "NOMINAL";

  const speedDisplay =
    typeof recommendedSpeedKmh === "number" ? recommendedSpeedKmh : "—";
  const speedPct =
    typeof recommendedSpeedKmh === "number"
      ? Math.min(100, Math.round((recommendedSpeedKmh / 100) * 100))
      : 0;
  const decelDelta =
    typeof recommendedSpeedKmh === "number"
      ? Math.max(0, 80 - recommendedSpeedKmh)
      : 0;

  return (
    <main className={`dashboard zerovis-dashboard state-${risk.toLowerCase()}`}>
      <header className="topbar command-bar">
        <div className="command-brand">
          <strong>ZEROVIS</strong>
          <span className="command-divider" />
          <span>YAMUNA EXPRESSWAY · KM 42–44</span>
        </div>

        <div className={`command-status status-${risk.toLowerCase()}`}>
          <i />
          <span>{statusLabel}</span>
        </div>

        <div className="command-right">
          <span className={`live-indicator-badge status-${apiStatus}`}>
            <i className="sim-dot" />
            <span>
              {apiStatus === "connected"
                ? "LIVE API"
                : apiStatus === "connecting"
                  ? "CONNECTING"
                  : apiStatus === "error"
                    ? "API ERROR"
                    : "API UNSET"}
            </span>
          </span>
          <button
            type="button"
            className="reset-icon"
            onClick={handleResetCorridor}
            disabled={isResetting || !isApiConfigured()}
            aria-label="Reset corridor"
            title="POST /corridor/{corridorId}/reset"
          >
            ↻
          </button>
        </div>
      </header>

      <section className="mission-grid">
        <section className="mission-left">
          <div className="section-heading">
            <div>
              <span className="section-kicker">LIVE API / {corridorId}</span>
              <h2>Expressway Digital Twin</h2>
            </div>

            <div className="corridor-inline-metrics">
              <div>
                <span>VISIBILITY</span>
                <strong>
                  {typeof visibilityMeters === "number" ? (
                    <>
                      {visibilityMeters}
                      <small>m</small>
                    </>
                  ) : (
                    "—"
                  )}
                </strong>
              </div>
              <div>
                <span>VEHICLES</span>
                <strong>
                  {!liveState.hasLiveData
                    ? "—"
                    : vehicles.length.toString().padStart(2, "0")}
                </strong>
              </div>
              <div>
                <span>ACTIVE CELL</span>
                <strong className="mono">
                  {activeGeohash ? `#${activeGeohash}` : "—"}
                </strong>
              </div>
            </div>
          </div>

          {liveState.falsePositiveSuppressed && (
            <div className="suppression-banner">
              <i />
              <span>
                SINGLE NODE DETECTED · FALSE POSITIVE SUPPRESSED — CORRIDOR
                CLEAR
              </span>
            </div>
          )}

          {apiError && (
            <div className="live-error-strip" role="alert">
              <span>{apiError}</span>
              {isApiConfigured() && (
                <button
                  type="button"
                  className="node-chip"
                  onClick={() => fetchLiveCorridorState()}
                >
                  RETRY
                </button>
              )}
            </div>
          )}

          <ExpresswaySimulator
            simulation={liveState}
            onSelectVehicle={handleSelectVehicle}
            liveHasData={liveState.hasLiveData}
          />

          <div className="tactical-dock">
            <div className="event-timeline" aria-label="Corridor event timeline">
              <span className="timeline-label">EVENT LOG</span>
              <div className="timeline-items">
                {eventTimeline.length === 0 ? (
                  <span className="inspector-empty">
                    No live corridor events yet.
                  </span>
                ) : (
                  eventTimeline.map((evt) => (
                    <div
                      key={evt.id || evt.seq}
                      className={`timeline-item evt-${evt.type}`}
                    >
                      <code>#{String(evt.seq).padStart(2, "0")}</code>
                      <strong>{evt.title}</strong>
                      <span>{evt.detail}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="live-dock-actions">
              <button
                type="button"
                className="scenario-button"
                disabled={!isApiConfigured()}
                onClick={() => fetchLiveCorridorState()}
              >
                <span>SYNC CORRIDOR STATE</span>
                <small>GET /corridor/{corridorId}/state</small>
              </button>

              <button
                type="button"
                className="scenario-button reset-button"
                disabled={isResetting || !isApiConfigured()}
                onClick={handleResetCorridor}
              >
                <span>{isResetting ? "RESETTING..." : "RESET CORRIDOR"}</span>
                <small>POST /corridor/{corridorId}/reset</small>
              </button>
            </div>
          </div>
        </section>

        <aside className="mission-right">
          <div className="section-heading">
            <div>
              <span className="section-kicker">DRIVER / INSTRUMENT CLUSTER</span>
              <h2>Driver Cockpit HUD</h2>
            </div>
            <span
              className={`section-meta cockpit-badge-${armed ? "armed" : "idle"}`}
            >
              {armed ? "AUDIO ARMED" : "STANDBY"}
            </span>
          </div>

          <div className="speed-hero">
            <div className="speed-hero-top">
              <span>RECOMMENDED SAFE SPEED</span>
              <span className="speed-limit-ratio">
                {typeof recommendedSpeedKmh === "number"
                  ? decelDelta > 0
                    ? `DECEL -${decelDelta} KM/H`
                    : `${recommendedSpeedKmh} / 100 KM/H`
                  : "AWAITING DATA"}
              </span>
            </div>
            <div className="speed-hero-value">
              <strong
                style={{ color: risk === "CLEAR" ? "#F8FAFC" : riskInfo.color }}
              >
                {speedDisplay}
              </strong>
              <small>KM/H</small>
            </div>
            <div className="speed-track" aria-hidden="true">
              <i
                style={{
                  width: `${speedPct}%`,
                  background: risk === "CLEAR" ? "#10B981" : riskInfo.color,
                }}
              />
            </div>
            <div className="speed-ticks" aria-hidden="true">
              <span>0</span>
              <span>20</span>
              <span>40</span>
              <span>60</span>
              <span>80</span>
              <span>100</span>
            </div>
            <span className="speed-caption">
              LINEAR DECELERATION &amp; CORRIDOR ADVISORY
            </span>
          </div>

          <DriverAudioHud
            armed={armed}
            onToggleArm={handleToggleArm}
            language={language}
            onSelectLanguage={setLanguage}
            risk={risk}
            scenario="LIVE"
            recommendedSpeed={recommendedSpeedKmh}
            visibilityMeters={visibilityMeters}
            activeGeohash={activeGeohash}
            onRequestVoiceAlert={handleRequestVoiceAlert}
            voiceRequestState={voiceRequestState}
            voiceError={voiceError}
          />

          <div className="aws-strip">
            <span>
              LATENCY{" "}
              <b>{typeof latencyMs === "number" ? `${latencyMs} ms` : "—"}</b>
            </span>
            <span>
              DDB KEY <b>{liveState.metadata?.ddbKey || "—"}</b>
            </span>
            <span>
              SFN EXEC <b>{liveState.metadata?.sfnExecution || "—"}</b>
            </span>
          </div>
        </aside>
      </section>

      <footer className="footer">
        <span>ZEROVIS · EXPRESSWAY VISIBILITY &amp; SAFETY SYSTEM</span>
        <span>YAMUNA CORRIDOR / NORTHBOUND</span>
      </footer>
    </main>
  );
}

export default App;
