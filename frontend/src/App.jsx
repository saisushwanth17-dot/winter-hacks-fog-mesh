import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import AwsPipelineStrip from "./components/AwsPipelineStrip";
import ConsensusSparkline from "./components/ConsensusSparkline";
import DriverAudioHud from "./components/DriverAudioHud";
import ExpresswaySimulator from "./components/ExpresswaySimulator";
import NotificationHistory from "./components/NotificationHistory";
import NotificationSettings from "./components/NotificationSettings";
import {
  clearNotificationHistory,
  isStandalonePwa,
  readNotificationHistory,
} from "./services/pushNotificationService";
import { registerZeroVisServiceWorker } from "./services/serviceWorkerRegistration";
import {
  CORRIDOR_TELEMETRY_ORIGIN,
  DEFAULT_CORRIDOR_ID,
  RISK_LEVELS,
  createSimulationState,
  stepSimulationState,
} from "./data/demoScenarios";
import {
  API_BASE_URL,
  getCorridorState,
  resetCorridor,
  sendTelemetry,
} from "./services/apiClient";

function formatShortArn(arn) {
  if (!arn) return "STANDBY";
  const parts = String(arn).split(":");
  const tail = parts[parts.length - 1] || arn;
  return tail.length > 22 ? `...${tail.slice(-20)}` : tail;
}

function syncSegmentsWithBackend(segments, targetGeohash, risk, score) {
  const isRisk = risk === "PILEUP_RISK" || risk === "PATCHY_FOG";
  const visibilityMeters =
    risk === "PILEUP_RISK" ? 20 : risk === "PATCHY_FOG" ? 65 : 500;
  return segments.map((seg) => {
    const affected =
      isRisk &&
      (seg.id === targetGeohash || seg.id === "ttnf8v" || seg.id === "ttnf8y");
    return {
      ...seg,
      risk: affected ? risk : "CLEAR",
      visibilityMeters: affected ? visibilityMeters : 500,
      isAffected: affected,
      consensusScore:
        affected && typeof score === "number" ? score : seg.consensusScore,
    };
  });
}

function buildScenarioEvents(prevState, nextState, nextSeqStart) {
  const events = [];
  let seq = nextSeqStart;

  if (nextState.scenario === "SINGLE VEHICLE") {
    const parked = nextState.vehicles[0];
    events.push({
      seq: seq++,
      type: "stopped",
      title: "Vehicle stopped.",
      detail: `${parked?.id || "V-204"} · #${nextState.activeGeohash}`,
    });
    if (nextState.falsePositiveSuppressed) {
      events.push({
        seq: seq++,
        type: "suppressed",
        title: "False positive suppressed.",
        detail: "1/3 vehicles — CLEAR",
      });
    }
  } else if (nextState.scenario === "BLACK FOG CONVOY") {
    events.push({
      seq: seq++,
      type: "detected",
      title: "Convoy burst.",
      detail: `${nextState.vehicles.length} nodes · #${nextState.activeGeohash}`,
    });
  } else {
    if (prevState.risk !== nextState.risk) {
      events.push({
        seq: seq++,
        type: "risk",
        title: "Corridor reset.",
        detail: `${prevState.risk} → CLEAR`,
      });
    } else {
      events.push({
        seq: seq++,
        type: "detected",
        title: "Corridor reset.",
        detail: `${nextState.vehicles.length} nominal nodes`,
      });
    }
  }

  return events;
}

function App() {
  const [simulation, setSimulation] = useState(() =>
    createSimulationState("NORMAL")
  );
  const [armed, setArmed] = useState(false);
  const [language, setLanguage] = useState("EN");
  const [backendStatus, setBackendStatus] = useState("CONNECTING");
  const [awsTelemetry, setAwsTelemetry] = useState({
    voiceId: "Kajal",
    voiceCached: false,
    voiceFallback: false,
    latencyMs: null,
    geohash: "ttnf8v",
    stepFunctionExecutionArn: null,
    consensusScore: 0,
  });
  const [consensusHistory, setConsensusHistory] = useState([
    { score: 0, risk: "CLEAR", ts: 0 },
    { score: 0, risk: "CLEAR", ts: 1 },
  ]);
  const [pulseTimestamps, setPulseTimestamps] = useState({});
  const [displaySpeed, setDisplaySpeed] = useState(90);
  const displaySpeedRef = useRef(90);
  const [copiedArn, setCopiedArn] = useState(false);
  const [notificationHistory, setNotificationHistory] = useState([]);
  const [installPromptEvent, setInstallPromptEvent] = useState(null);
  const [standaloneMode, setStandaloneMode] = useState(() => isStandalonePwa());

  const eventSeqRef = useRef(2);
  const scenarioRunRef = useRef(0);
  const [eventTimeline, setEventTimeline] = useState([
    {
      seq: 1,
      type: "detected",
      title: "Mesh initialized.",
      detail: "3 nominal nodes",
    },
  ]);

  const pushConsensusPoint = useCallback((score, riskLabel) => {
    const safeScore = Math.max(0, Math.min(1, Number(score) || 0));
    setConsensusHistory((prev) =>
      [...prev, { score: safeScore, risk: riskLabel, ts: Date.now() }].slice(-28)
    );
  }, []);

  const triggerPulses = useCallback((stages) => {
    const now = Date.now();
    setPulseTimestamps((prev) => {
      const next = { ...prev };
      stages.forEach((stage) => {
        next[stage] = now;
      });
      return next;
    });
  }, []);

  useEffect(() => {
    let frameId;
    let lastTime = performance.now();
    const tick = (now) => {
      const dtScale = Math.min(2.5, (now - lastTime) / 33.33);
      lastTime = now;
      setSimulation((prev) => stepSimulationState(prev, dtScale));
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, []);

  // Initial backend probe to detect live AWS / local server vs offline fallback
  useEffect(() => {
    let cancelled = false;
    getCorridorState(DEFAULT_CORRIDOR_ID)
      .then((data) => {
        if (cancelled) return;
        setBackendStatus("LIVE");
        const seg = data?.segments?.[0];
        if (seg?.geohash) {
          setAwsTelemetry((prev) => ({
            ...prev,
            geohash: seg.geohash,
            stepFunctionExecutionArn:
              seg.lastExecutionArn || prev.stepFunctionExecutionArn,
            consensusScore: seg.consensusScore ?? prev.consensusScore,
          }));
        }
        triggerPulses(["apigw", "lambda", "ddb"]);
      })
      .catch(() => {
        if (!cancelled) {
          setBackendStatus("OFFLINE");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [triggerPulses]);

  useEffect(() => {
    void registerZeroVisServiceWorker();
    void readNotificationHistory().then(setNotificationHistory);

    const handleBeforeInstall = (e) => {
      e.preventDefault();
      setInstallPromptEvent(e);
    };
    const handleAppInstalled = () => {
      setInstallPromptEvent(null);
      setStandaloneMode(true);
    };
    const handleSwMessage = (event) => {
      const msg = event && event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "ZEROVIS_PUSH_RECEIVED") {
        void readNotificationHistory().then(setNotificationHistory);
      }
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleAppInstalled);
    if (navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === "function") {
      navigator.serviceWorker.addEventListener("message", handleSwMessage);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("appinstalled", handleAppInstalled);
      if (navigator.serviceWorker && typeof navigator.serviceWorker.removeEventListener === "function") {
        navigator.serviceWorker.removeEventListener("message", handleSwMessage);
      }
    };
  }, []);

  // Spring/lerp transition for hero safe speed readout (90 -> 45 -> 25)
  useEffect(() => {
    const targetSpeed = simulation.recommendedSpeedKmh;
    if (Math.round(displaySpeedRef.current) === targetSpeed) return undefined;

    let frameId = null;
    const animateSpeed = () => {
      const current = displaySpeedRef.current;
      const diff = targetSpeed - current;
      if (Math.abs(diff) <= 0.45) {
        displaySpeedRef.current = targetSpeed;
        setDisplaySpeed(targetSpeed);
        return;
      }
      const next = current + diff * 0.22;
      displaySpeedRef.current = next;
      setDisplaySpeed(Math.round(next));
      frameId = requestAnimationFrame(animateSpeed);
    };
    frameId = requestAnimationFrame(animateSpeed);
    return () => {
      if (frameId) cancelAnimationFrame(frameId);
    };
  }, [simulation.recommendedSpeedKmh]);

  const appendEvents = useCallback((newEvents) => {
    if (!newEvents.length) return;
    eventSeqRef.current += newEvents.length;
    setEventTimeline((prev) =>
      [...newEvents].sort((a, b) => b.seq - a.seq).concat(prev).slice(0, 4)
    );
  }, []);

  const handleVoiceTelemetry = useCallback((voiceMeta) => {
    setAwsTelemetry((prev) => ({
      ...prev,
      voiceId: voiceMeta.voiceId || prev.voiceId,
      voiceCached: Boolean(voiceMeta.voiceCached),
      voiceFallback: Boolean(voiceMeta.voiceFallback),
      latencyMs:
        voiceMeta.voiceLatencyMs !== null &&
        voiceMeta.voiceLatencyMs !== undefined
          ? voiceMeta.voiceLatencyMs
          : prev.latencyMs,
    }));
    triggerPulses(["apigw", "lambda", "polly"]);
  }, [triggerPulses]);

  const applyScenario = async (key) => {
    const runId = ++scenarioRunRef.current;
    const nextLocalState = createSimulationState(key);

    // Start live BLACK FOG CONVOY in CLEAR approach so backend telemetry drives CLEAR -> PATCHY_FOG -> PILEUP_RISK smoothly
    const initialState =
      key === "BLACK FOG CONVOY"
        ? {
            ...nextLocalState,
            risk: "CLEAR",
            visibilityMeters: 500,
            recommendedSpeedKmh: 90,
            fogZones: [],
            geohashSegments: syncSegmentsWithBackend(
              nextLocalState.geohashSegments,
              "ttnf8v",
              "CLEAR",
              0
            ),
          }
        : nextLocalState;

    const localEvents = buildScenarioEvents(
      simulation,
      initialState,
      eventSeqRef.current
    );
    setSimulation(initialState);
    appendEvents(localEvents);

    try {
      try {
        await resetCorridor(DEFAULT_CORRIDOR_ID);
      } catch (resetErr) {
        if (resetErr?.status === 401 || resetErr?.status === 403) {
          appendEvents([
            {
              seq: eventSeqRef.current,
              type: "clear",
              title: "Reset Protected (Auth Required)",
              detail:
                "Corridor reset skipped without operator token; existing server hazard state remains active until reset or 180s decay.",
            },
          ]);
        } else {
          throw resetErr;
        }
      }
      if (scenarioRunRef.current !== runId) return;

      if (key === "NORMAL") {
        const stateData = await getCorridorState(DEFAULT_CORRIDOR_ID);
        if (scenarioRunRef.current !== runId) return;
        setBackendStatus("LIVE");
        const cleanGeohash = stateData?.segments?.[0]?.geohash || "ttnf8v";
        setAwsTelemetry((prev) => ({
          voiceId: "Kajal",
          voiceCached: false,
          voiceFallback: false,
          latencyMs: prev.latencyMs ?? 8,
          geohash: cleanGeohash,
          stepFunctionExecutionArn: null,
          consensusScore: 0,
        }));
        setPulseTimestamps({
          apigw: Date.now(),
          lambda: Date.now(),
          ddb: Date.now(),
        });
        pushConsensusPoint(0, "CLEAR");
        setSimulation((prev) => ({
          ...prev,
          activeGeohash: cleanGeohash,
        }));
        return;
      }

      if (key === "SINGLE VEHICLE") {
        const parkedRes = await sendTelemetry({
          vehicleId: "VEH-UP16-PARKED-1",
          corridorId: DEFAULT_CORRIDOR_ID,
          lat: CORRIDOR_TELEMETRY_ORIGIN.lat,
          lon: CORRIDOR_TELEMETRY_ORIGIN.lon,
          speedKmph: 0,
          prevSpeedKmph: 60,
          visibilityScore: 0.1,
          timestampMs: Date.now(),
        });
        if (scenarioRunRef.current !== runId) return;
        setBackendStatus("LIVE");
        const gh = parkedRes.geohash || "ttnf8v";
        const segState = parkedRes.segmentState || "CLEAR";
        const score = parkedRes.consensusScore ?? 0;
        setSimulation((prev) => ({
          ...prev,
          risk: segState,
          recommendedSpeedKmh: parkedRes.recommendedSpeedKmph ?? 90,
          falsePositiveSuppressed: Boolean(parkedRes.falsePositiveSuppressed),
          activeGeohash: gh,
          geohashSegments: syncSegmentsWithBackend(
            prev.geohashSegments,
            gh,
            segState,
            score
          ),
        }));
        setAwsTelemetry((prev) => ({
          ...prev,
          geohash: gh,
          latencyMs: parkedRes.processingLatencyMs ?? prev.latencyMs,
          consensusScore: score,
          stepFunctionExecutionArn:
            parkedRes.stepFunctionExecutionArn || prev.stepFunctionExecutionArn,
        }));
        triggerPulses(["apigw", "lambda", "ddb"]);
        pushConsensusPoint(score, segState);
        return;
      }

      if (key === "BLACK FOG CONVOY") {
        pushConsensusPoint(0.08, "CLEAR");
        const convoyVehicles = [
          { id: "VEH-UP16-301", speed: 8, prev: 90, vis: 0.06 },
          { id: "VEH-UP16-302", speed: 10, prev: 90, vis: 0.06 },
          { id: "VEH-UP16-303", speed: 9, prev: 88, vis: 0.05 },
          { id: "VEH-UP16-304", speed: 7, prev: 92, vis: 0.05 },
        ];

        for (let idx = 0; idx < convoyVehicles.length; idx += 1) {
          if (scenarioRunRef.current !== runId) return;
          const v = convoyVehicles[idx];
          const res = await sendTelemetry({
            vehicleId: v.id,
            corridorId: DEFAULT_CORRIDOR_ID,
            lat: CORRIDOR_TELEMETRY_ORIGIN.lat,
            lon: CORRIDOR_TELEMETRY_ORIGIN.lon,
            speedKmph: v.speed,
            prevSpeedKmph: v.prev,
            visibilityScore: v.vis,
            timestampMs: Date.now(),
          });
          if (scenarioRunRef.current !== runId) return;

          setBackendStatus("LIVE");
          const segState = res.segmentState || "CLEAR";
          const gh = res.geohash || "ttnf8v";
          const score = res.consensusScore ?? 0;
          const visMeters =
            segState === "PILEUP_RISK" ? 20 : segState === "PATCHY_FOG" ? 65 : 500;
          const fogZonesNext =
            segState === "CLEAR"
              ? []
              : [
                  {
                    startPct: 25,
                    widthPct: 50,
                    intensity: segState === "PILEUP_RISK" ? "black" : "patchy",
                  },
                ];

          setSimulation((prev) => ({
            ...prev,
            risk: segState,
            visibilityMeters: visMeters,
            recommendedSpeedKmh:
              res.recommendedSpeedKmph ?? prev.recommendedSpeedKmh,
            falsePositiveSuppressed: Boolean(res.falsePositiveSuppressed),
            activeGeohash: gh,
            fogZones: fogZonesNext,
            geohashSegments: syncSegmentsWithBackend(
              prev.geohashSegments,
              gh,
              segState,
              score
            ),
          }));
          setAwsTelemetry((prev) => ({
            ...prev,
            geohash: gh,
            latencyMs: res.processingLatencyMs ?? prev.latencyMs,
            consensusScore: score,
            stepFunctionExecutionArn:
              res.stepFunctionExecutionArn || prev.stepFunctionExecutionArn,
          }));
          triggerPulses(
            res.stepFunctionExecutionArn
              ? ["apigw", "lambda", "ddb", "sfn"]
              : ["apigw", "lambda", "ddb"]
          );
          pushConsensusPoint(score, segState);

          if (res.stateChanged) {
            appendEvents([
              {
                seq: eventSeqRef.current,
                type: "risk",
                title: `AWS → ${segState}`,
                detail: `Score ${score.toFixed(2)} · ${res.activeVehiclesInSegment} veh`,
              },
            ]);
          }

          if (idx < convoyVehicles.length - 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 210));
          }
        }

        const finalState = await getCorridorState(DEFAULT_CORRIDOR_ID);
        if (scenarioRunRef.current !== runId) return;
        const seg = finalState?.segments?.[0];
        if (seg) {
          const finalRisk = seg.state || "PILEUP_RISK";
          const finalScore = seg.consensusScore ?? awsTelemetry.consensusScore;
          setSimulation((prev) => ({
            ...prev,
            risk: finalRisk,
            visibilityMeters: finalRisk === "PILEUP_RISK" ? 20 : 65,
            recommendedSpeedKmh:
              seg.recommendedSpeedKmph ?? prev.recommendedSpeedKmh,
            activeGeohash: seg.geohash || prev.activeGeohash,
            fogZones: [{ startPct: 25, widthPct: 50, intensity: "black" }],
            geohashSegments: syncSegmentsWithBackend(
              prev.geohashSegments,
              seg.geohash || prev.activeGeohash,
              finalRisk,
              finalScore
            ),
          }));
          setAwsTelemetry((prev) => ({
            ...prev,
            geohash: seg.geohash || prev.geohash,
            consensusScore: finalScore,
            stepFunctionExecutionArn:
              seg.lastExecutionArn || prev.stepFunctionExecutionArn,
          }));
        }
      }
    } catch {
      if (scenarioRunRef.current === runId) {
        setBackendStatus("OFFLINE");
        setSimulation(nextLocalState);
        if (key === "BLACK FOG CONVOY") {
          pushConsensusPoint(0.91, "PILEUP_RISK");
        }
      }
    }
  };

  const handleSelectVehicle = (vehicleId) =>
    setSimulation((prev) => ({ ...prev, selectedVehicleId: vehicleId }));

  const handleToggleArm = () => {
    const nextArmed = !armed;
    setArmed(nextArmed);
    if (nextArmed) {
      appendEvents([
        {
          seq: eventSeqRef.current,
          type: "audio",
          title: "Audio HUD armed.",
          detail: `${language === "EN" ? "en-IN" : "hi-IN"} · ${simulation.risk}`,
        },
      ]);
    }
  };

  const handleCopyArn = () => {
    if (!awsTelemetry.stepFunctionExecutionArn || !navigator.clipboard) return;
    navigator.clipboard
      .writeText(awsTelemetry.stepFunctionExecutionArn)
      .then(() => {
        setCopiedArn(true);
        window.setTimeout(() => setCopiedArn(false), 1500);
      })
      .catch(() => {});
  };

  const {
    scenario,
    risk,
    vehicles,
    visibilityMeters,
    recommendedSpeedKmh,
    activeGeohash,
  } = simulation;

  const riskInfo = RISK_LEVELS[risk] || RISK_LEVELS.CLEAR;
  const statusLabel =
    risk === "PILEUP_RISK"
      ? "PILE-UP RISK"
      : risk === "PATCHY_FOG"
        ? "PATCHY FOG"
        : "NOMINAL";

  const speedPct = Math.min(100, Math.round((displaySpeed / 100) * 100));
  const decelDelta = Math.max(0, 90 - displaySpeed);
  const isAwsGateway = API_BASE_URL.includes("execute-api");
  const modeBadgeLabel =
    backendStatus === "OFFLINE"
      ? "OFFLINE FALLBACK"
      : isAwsGateway
        ? "LIVE AWS API"
        : "LOCAL API";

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
          <span
            className={`sim-badge ${
              backendStatus === "OFFLINE" ? "badge-offline" : "badge-live"
            }`}
            title={`API Base: ${API_BASE_URL}`}
          >
            <i className="sim-dot" />
            <span>{modeBadgeLabel}</span>
          </span>
          <button
            type="button"
            className="reset-icon"
            onClick={() => void applyScenario("NORMAL")}
            aria-label="Reset corridor"
            title="Reset corridor"
          >
            ↻
          </button>
        </div>
      </header>

      <section className="mission-grid">
        <section className="mission-left">
          <div className="section-heading">
            <div>
              <span className="section-kicker">CORRIDOR / DIGITAL TWIN</span>
              <h2>Expressway Digital Twin</h2>
            </div>

            <div className="corridor-inline-metrics">
              <div>
                <span>VISIBILITY</span>
                <strong>
                  {visibilityMeters}
                  <small>m</small>
                </strong>
              </div>
              <div>
                <span>VEHICLES</span>
                <strong>{vehicles.length.toString().padStart(2, "0")}</strong>
              </div>
              <div>
                <span>ACTIVE CELL</span>
                <strong className="mono">#{activeGeohash}</strong>
              </div>
            </div>
          </div>

          {simulation.falsePositiveSuppressed && (
            <div className="suppression-banner">
              <i />
              <span>
                SINGLE NODE DETECTED · FALSE POSITIVE SUPPRESSED (1/3 VEHICLES) —
                CORRIDOR CLEAR
              </span>
            </div>
          )}

          <ExpresswaySimulator
            simulation={simulation}
            onSelectVehicle={handleSelectVehicle}
          />

          <div className="tactical-dock">
            <div className="event-timeline" aria-label="Simulator event timeline">
              <span className="timeline-label">EVENT LOG</span>
              <div className="timeline-items">
                {eventTimeline.map((evt) => (
                  <div
                    key={evt.seq}
                    className={`timeline-item evt-${evt.type}`}
                  >
                    <code>#{String(evt.seq).padStart(2, "0")}</code>
                    <strong>{evt.title}</strong>
                    <span>{evt.detail}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="scenario-buttons-grid">
              <button
                type="button"
                className={`scenario-button ${
                  scenario === "SINGLE VEHICLE" ? "active-warning" : ""
                }`}
                onClick={() => void applyScenario("SINGLE VEHICLE")}
              >
                <span>[01] SINGLE PARKED CAR</span>
                <small>FALSE-POSITIVE SUPPRESSION</small>
              </button>

              <button
                type="button"
                className={`scenario-button danger-button ${
                  scenario === "BLACK FOG CONVOY" ? "active-danger" : ""
                }`}
                onClick={() => void applyScenario("BLACK FOG CONVOY")}
              >
                <span>[02] BLACK-FOG CONVOY</span>
                <small>PILEUP_RISK · 20 m · 25 km/h</small>
              </button>

              <button
                type="button"
                className={`scenario-button reset-button ${
                  scenario === "NORMAL" ? "active-clear" : ""
                }`}
                onClick={() => void applyScenario("NORMAL")}
              >
                <span>[03] RESET CORRIDOR</span>
                <small>CLEAR · 500 m · 90 km/h</small>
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
                {decelDelta > 0
                  ? `DECEL -${decelDelta} KM/H`
                  : `${recommendedSpeedKmh} / 100 KM/H`}
              </span>
            </div>
            <div className="speed-hero-value">
              <strong
                style={{ color: risk === "CLEAR" ? "#F8FAFC" : riskInfo.color }}
              >
                {displaySpeed}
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

          <ConsensusSparkline
            history={consensusHistory}
            currentScore={awsTelemetry.consensusScore}
            risk={risk}
            suppressed={simulation.falsePositiveSuppressed}
          />

          <DriverAudioHud
            armed={armed}
            onToggleArm={handleToggleArm}
            language={language}
            onSelectLanguage={setLanguage}
            risk={risk}
            scenario={scenario}
            recommendedSpeed={recommendedSpeedKmh}
            visibilityMeters={visibilityMeters}
            activeGeohash={activeGeohash}
            corridorId={DEFAULT_CORRIDOR_ID}
            onVoiceTelemetry={handleVoiceTelemetry}
          />

          <AwsPipelineStrip
            backendStatus={backendStatus}
            awsTelemetry={awsTelemetry}
            risk={risk}
            pulseTimestamps={pulseTimestamps}
          />

          <div className="aws-strip aws-telemetry-grid">
            <span>
              VOICE
              <b>
                {awsTelemetry.voiceFallback
                  ? "FALLBACK"
                  : `${awsTelemetry.voiceId}${awsTelemetry.voiceCached ? " · CACHE" : " · NEURAL"}`}
              </b>
            </span>
            <span>
              LATENCY
              <b>
                {awsTelemetry.latencyMs !== null
                  ? `${awsTelemetry.latencyMs} MS`
                  : "-- MS"}
              </b>
            </span>
            <span
              className="aws-ddb-row"
              title={`CORRIDOR#${DEFAULT_CORRIDOR_ID}#GH#${awsTelemetry.geohash}`}
            >
              DDB KEY
              <b>
                CORRIDOR#{DEFAULT_CORRIDOR_ID}#GH#{awsTelemetry.geohash}
              </b>
            </span>
            <button
              type="button"
              className="arn-chip"
              onClick={handleCopyArn}
              title={
                awsTelemetry.stepFunctionExecutionArn ||
                "No Step Functions execution triggered yet"
              }
            >
              SFN{" "}
              <b>
                {copiedArn
                  ? "COPIED"
                  : formatShortArn(awsTelemetry.stepFunctionExecutionArn)}
              </b>
            </button>
          </div>
        </aside>
      </section>

      <section className="proactive-grid" aria-label="Proactive hazard notifications">
        <NotificationSettings
          onHistoryUpdated={setNotificationHistory}
          installPromptEvent={installPromptEvent}
          isStandalone={standaloneMode}
          onClearInstallPrompt={() => setInstallPromptEvent(null)}
          initialCorridorId={DEFAULT_CORRIDOR_ID}
        />
        <NotificationHistory
          records={notificationHistory}
          onClearHistory={() => {
            void clearNotificationHistory().then(() => setNotificationHistory([]));
          }}
        />
      </section>

      <footer className="footer">
        <span>ZEROVIS · EXPRESSWAY VISIBILITY &amp; SAFETY SYSTEM</span>
        <span>YAMUNA CORRIDOR / NORTHBOUND</span>
      </footer>
    </main>
  );
}

export default App;
