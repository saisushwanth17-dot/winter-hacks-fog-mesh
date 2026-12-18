import { useEffect, useRef, useState } from "react";
import "./App.css";
import DriverAudioHud from "./components/DriverAudioHud";
import ExpresswaySimulator from "./components/ExpresswaySimulator";
import {
  RISK_LEVELS,
  createSimulationState,
  stepSimulationState,
} from "./data/demoScenarios";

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
        detail: "Corridor CLEAR",
      });
    }
  } else if (nextState.scenario === "BLACK FOG CONVOY") {
    events.push({
      seq: seq++,
      type: "detected",
      title: "Vehicle detected.",
      detail: `${nextState.vehicles.length} convoy nodes`,
    });
    if (prevState.risk !== nextState.risk) {
      events.push({
        seq: seq++,
        type: "risk",
        title: "Corridor risk changed.",
        detail: `${prevState.risk} → ${nextState.risk}`,
      });
    }
  } else {
    if (prevState.risk !== nextState.risk) {
      events.push({
        seq: seq++,
        type: "risk",
        title: "Corridor risk changed.",
        detail: `${prevState.risk} → ${nextState.risk}`,
      });
    }
    events.push({
      seq: seq++,
      type: "detected",
      title: "Vehicle detected.",
      detail: `${nextState.vehicles.length} nominal nodes`,
    });
  }

  return events;
}

function App() {
  const [simulation, setSimulation] = useState(() =>
    createSimulationState("NORMAL")
  );
  const [armed, setArmed] = useState(false);
  const [language, setLanguage] = useState("EN");
  const eventSeqRef = useRef(2);
  const [eventTimeline, setEventTimeline] = useState([
    {
      seq: 1,
      type: "detected",
      title: "Vehicle detected.",
      detail: "3 nominal nodes",
    },
  ]);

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

  const appendEvents = (newEvents) => {
    if (!newEvents.length) return;
    eventSeqRef.current += newEvents.length;
    setEventTimeline((prev) => [...newEvents.reverse(), ...prev].slice(0, 4));
  };

  const applyScenario = (key) => {
    const nextState = createSimulationState(key);
    const newEvents = buildScenarioEvents(
      simulation,
      nextState,
      eventSeqRef.current
    );
    setSimulation(nextState);
    appendEvents(newEvents);
  };

  const handleSelectVehicle = (vehicleId) =>
    setSimulation((prev) => ({ ...prev, selectedVehicleId: vehicleId }));

  const handleToggleArm = () => {
    setArmed((prev) => {
      const nextArmed = !prev;
      if (nextArmed) {
        appendEvents([
          {
            seq: eventSeqRef.current,
            type: "audio",
            title: "Audio advisory activated.",
            detail: `${language === "EN" ? "en-IN" : "hi-IN"} · ${simulation.risk}`,
          },
        ]);
      }
      return nextArmed;
    });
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

  const speedPct = Math.min(100, Math.round((recommendedSpeedKmh / 100) * 100));
  const decelDelta = Math.max(0, 80 - recommendedSpeedKmh);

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
          <span className="sim-badge">
            <i className="sim-dot" />
            <span>SIMULATION</span>
          </span>
          <button
            type="button"
            className="reset-icon"
            onClick={() => applyScenario("NORMAL")}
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
                SINGLE NODE DETECTED · FALSE POSITIVE SUPPRESSED — CORRIDOR
                CLEAR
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
                onClick={() => applyScenario("SINGLE VEHICLE")}
              >
                <span>[01] SINGLE PARKED CAR</span>
                <small>FALSE-POSITIVE SUPPRESSION</small>
              </button>

              <button
                type="button"
                className={`scenario-button danger-button ${
                  scenario === "BLACK FOG CONVOY" ? "active-danger" : ""
                }`}
                onClick={() => applyScenario("BLACK FOG CONVOY")}
              >
                <span>[02] BLACK-FOG CONVOY</span>
                <small>PILEUP_RISK · 20 m · 20 km/h</small>
              </button>

              <button
                type="button"
                className={`scenario-button reset-button ${
                  scenario === "NORMAL" ? "active-clear" : ""
                }`}
                onClick={() => applyScenario("NORMAL")}
              >
                <span>[03] RESET CORRIDOR</span>
                <small>CLEAR · 500 m · 80 km/h</small>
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
                {recommendedSpeedKmh}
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
            scenario={scenario}
            recommendedSpeed={recommendedSpeedKmh}
            visibilityMeters={visibilityMeters}
            activeGeohash={activeGeohash}
          />

          <div className="aws-strip">
            <span>
              VOICE ENGINE <b>POLLY / KAJAL NEURAL</b>
            </span>
            <span>
              CORRIDOR <b>GEOHASH-6</b>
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
