import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import AmbientBackground from "./components/AmbientBackground";
import AwsPipelineStrip from "./components/AwsPipelineStrip";
import ConsensusSparkline from "./components/ConsensusSparkline";
import DriverAudioHud from "./components/DriverAudioHud";
import DriverCopilotView from "./components/DriverCopilotView";
import ExpresswaySimulator from "./components/ExpresswaySimulator";
import RoutePlannerView from "./components/RoutePlannerView";
import SettingsView from "./components/SettingsView";
import { useDriverGps } from "./hooks/useDriverGps";
import { useScrollReveal } from "./hooks/useScrollReveal";
import {
  loadSettings,
  resetSettingsStorage,
  saveSettings,
} from "./services/settingsStore";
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
  getSatelliteWeather,
  resetCorridor,
  sendTelemetry,
} from "./services/apiClient";
import { CORRIDOR_CATALOG } from "./data/corridorRoutes";
import {
  fetchHighwayRoute,
  fetchNearbyHighwayDestinations,
  fetchNearbySafeStops,
} from "./services/routingAndMapService";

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
  const [activeTab, setActiveTab] = useState("copilot");
  const [selectedCorridorId, setSelectedCorridorId] = useState(DEFAULT_CORRIDOR_ID);
  const [simulation, setSimulation] = useState(() =>
    createSimulationState("NORMAL")
  );
  const [armed, setArmed] = useState(false);
  const [settings, setSettings] = useState(() => loadSettings());
  const language = settings.assistance.language;
  const setLanguage = useCallback((nextLang) => {
    setSettings((prev) => ({
      ...prev,
      assistance: {
        ...prev.assistance,
        language: nextLang === "HI" ? "HI" : "EN",
      },
    }));
  }, []);
  const setVoiceGuidanceEnabled = useCallback((enabled) => {
    setSettings((prev) => ({
      ...prev,
      assistance: {
        ...prev.assistance,
        voiceGuidance: Boolean(enabled),
      },
    }));
  }, []);
  const handleUpdateSettings = useCallback((updater) => {
    setSettings((prev) =>
      typeof updater === "function" ? updater(prev) : updater
    );
  }, []);
  const handleResetSettings = useCallback(() => {
    setSettings(resetSettingsStorage());
  }, []);

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.theme = settings.app.theme;
    document.documentElement.dataset.motion = settings.app.reducedMotion;
  }, [settings.app.theme, settings.app.reducedMotion]);

  const voiceSettings = {
    voiceGuidance: settings.assistance.voiceGuidance,
    volume: settings.assistance.volume,
    soundEnabled: settings.notifications.soundEnabled,
    repeatCritical: settings.assistance.repeatCritical,
    announcementStyle: settings.assistance.announcementStyle,
  };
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
  const [dockRevealRef, dockVisible] = useScrollReveal();
  const [footerRevealRef, footerVisible] = useScrollReveal();
  const hasMountedRef = useRef(false);

  // Smoothly scroll back to the top when navigating between primary tabs
  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    try {
      const reduced =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
        window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
      }
    } catch {
      // Ignore in headless environments
    }
  }, [activeTab]);

  const eventSeqRef = useRef(2);
  const scenarioRunRef = useRef(0);
  const sharedLastAlertRef = useRef({ key: "", lastSpokenAt: 0 });
  const getLastSpokenAlertKey = useCallback(
    () => sharedLastAlertRef.current.key,
    []
  );
  const setLastSpokenAlertKey = useCallback((key) => {
    sharedLastAlertRef.current = {
      key: key || "",
      lastSpokenAt: key ? Date.now() : 0,
    };
  }, []);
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
    } else {
      setLastSpokenAlertKey("");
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

  const handleGpsTelemetryAccepted = useCallback(
    (resp) => {
      if (!resp) return;
      setBackendStatus("LIVE");
      const nextRisk = resp.segmentState || "CLEAR";
      setAwsTelemetry((prev) => ({
        ...prev,
        latencyMs: resp.processingLatencyMs ?? prev.latencyMs,
        geohash: resp.geohash || prev.geohash,
        stepFunctionExecutionArn:
          resp.stepFunctionExecutionArn || prev.stepFunctionExecutionArn,
        consensusScore:
          typeof resp.consensusScore === "number"
            ? resp.consensusScore
            : prev.consensusScore,
      }));
      setSimulation((prev) => ({
        ...prev,
        risk: nextRisk,
        recommendedSpeedKmh: resp.recommendedSpeedKmph ?? prev.recommendedSpeedKmh,
        visibilityMeters:
          nextRisk === "PILEUP_RISK" ? 20 : nextRisk === "PATCHY_FOG" ? 65 : 500,
        activeGeohash: resp.geohash || prev.activeGeohash,
        falsePositiveSuppressed: Boolean(resp.falsePositiveSuppressed),
        geohashSegments: syncSegmentsWithBackend(
          prev.geohashSegments,
          resp.geohash,
          nextRisk,
          resp.consensusScore
        ),
      }));
    },
    []
  );

  const gpsState = useDriverGps({
    corridorId: selectedCorridorId,
    onTelemetryAccepted: handleGpsTelemetryAccepted,
    gpsSharingEnabled: settings.privacy.gpsSharingEnabled,
    locationAccessMode: settings.privacy.locationAccessMode,
  });

  // Shared live Route, OSM Safe Stops, Nearby Destinations & Open-Meteo/NOAA Weather
  const [selectedDestination, setSelectedDestination] = useState(null);
  const [routeData, setRouteData] = useState(null);
  const [safeStops, setSafeStops] = useState([]);
  const [satelliteWeather, setSatelliteWeather] = useState(null);
  const [routeWeatherZones, setRouteWeatherZones] = useState([]);
  const [nearbyDestinations, setNearbyDestinations] = useState(null);
  const [isPlanningRoute, setIsPlanningRoute] = useState(false);
  const lastFetchedCityKeyRef = useRef("");

  const handleClearTripData = useCallback(async () => {
    setSelectedDestination(null);
    setRouteData(null);
    setSafeStops([]);
    setSatelliteWeather(null);
    setRouteWeatherZones([]);
    setNearbyDestinations(null);
    await clearNotificationHistory();
    setNotificationHistory([]);
    try {
      window.localStorage.removeItem("zerovis_driver_vehicle_id");
    } catch {
      // Ignore storage access errors
    }
  }, []);

  useEffect(() => {
    const pos = gpsState.position;
    if (!pos) return;
    const key = `${pos.lat.toFixed(2)},${pos.lon.toFixed(2)}`;
    if (lastFetchedCityKeyRef.current === key) return;
    lastFetchedCityKeyRef.current = key;

    void fetchNearbyHighwayDestinations(pos.lat, pos.lon).then((places) => {
      if (places && places.length > 0) {
        setNearbyDestinations(places);
      }
    });
  }, [gpsState.position]);

  const handleSelectDestination = useCallback(
    async (dest) => {
      if (!dest) {
        setSelectedDestination(null);
        return;
      }
      setIsPlanningRoute(true);
      setSelectedDestination(dest);
      setSafeStops([]);
      setRouteWeatherZones([]);
      if (dest.corridorId) {
        setSelectedCorridorId(dest.corridorId);
      }

      const activeCorridor =
        CORRIDOR_CATALOG[dest.corridorId || selectedCorridorId] ||
        CORRIDOR_CATALOG[DEFAULT_CORRIDOR_ID];
      const origin = gpsState.position || activeCorridor.defaultCenter;

      const route = await fetchHighwayRoute(origin, {
        lat: dest.lat,
        lon: dest.lon,
      });
      setRouteData(route);

      // Sample Open-Meteo + NOAA METAR along 3 zones of the route:
      // Zone 0: 20%-48% (sample 0.35), Zone 1: 48%-78% (sample 0.65), Zone 2: 78%-100% (sample 0.96)
      const coords = route?.coordinates || [];
      const zoneDefs = [
        { sampleFrac: 0.35, startFrac: 0.2, endFrac: 0.48 },
        { sampleFrac: 0.65, startFrac: 0.48, endFrac: 0.78 },
        { sampleFrac: 0.96, startFrac: 0.78, endFrac: 1.0 },
      ];
      const samplePts =
        coords.length >= 4
          ? zoneDefs.map((z) => {
              const pt =
                coords[
                  Math.min(coords.length - 1, Math.floor(z.sampleFrac * (coords.length - 1)))
                ];
              return { ...z, lat: pt[1], lon: pt[0] };
            })
          : [{ sampleFrac: 1, startFrac: 0.75, endFrac: 1.0, lat: dest.lat, lon: dest.lon }];

      const [weatherResults, stops] = await Promise.all([
        Promise.all(
          samplePts.map((pt) => getSatelliteWeather(pt.lat, pt.lon).catch(() => null))
        ),
        fetchNearbySafeStops(origin.lat, origin.lon, coords),
      ]);

      const zones = samplePts
        .map((pt, idx) => {
          const w = weatherResults[idx];
          if (!w) return null;
          const isDense = w.satelliteFogRisk === "DENSE_FOG_ADVISORY";
          const isPatchy =
            w.satelliteFogRisk === "PATCHY_FOG" || (w.metar?.metarScore || 0) >= 0.35;
          const zoneRisk = isDense ? "PILEUP_RISK" : isPatchy ? "PATCHY_FOG" : "CLEAR";
          return {
            startFrac: pt.startFrac,
            endFrac: pt.endFrac,
            risk: zoneRisk,
          };
        })
        .filter(Boolean);
      setRouteWeatherZones(zones);

      const validWeathers = weatherResults.filter(Boolean);
      const worstWeather =
        validWeathers.find((w) => w.satelliteFogRisk === "DENSE_FOG_ADVISORY") ||
        validWeathers.find((w) => w.satelliteFogRisk === "PATCHY_FOG") ||
        validWeathers.find((w) => (w.metar?.metarScore || 0) >= 0.35) ||
        validWeathers[validWeathers.length - 1] ||
        null;

      if (worstWeather) setSatelliteWeather(worstWeather);
      setSafeStops(stops || []);
      setIsPlanningRoute(false);
    },
    [gpsState.position, selectedCorridorId]
  );

  // Poll live corridor state every 5s so Driver Co-Pilot stays synced with AWS DynamoDB
  useEffect(() => {
    if (activeTab === "demo") return undefined;
    const poll = () => {
      getCorridorState(selectedCorridorId)
        .then((data) => {
          setBackendStatus("LIVE");
          const overall = data?.overallStatus || "CLEAR";
          const seg = data?.segments?.[0];
          if (!seg) return;
          setSimulation((prev) => ({
            ...prev,
            risk: overall,
            recommendedSpeedKmh: seg.recommendedSpeedKmph ?? prev.recommendedSpeedKmh,
            visibilityMeters:
              overall === "PILEUP_RISK" ? 20 : overall === "PATCHY_FOG" ? 65 : 500,
            activeGeohash: seg.geohash || prev.activeGeohash,
            geohashSegments: syncSegmentsWithBackend(
              prev.geohashSegments,
              seg.geohash,
              overall,
              seg.consensusScore
            ),
          }));
        })
        .catch(() => {});
    };
    poll();
    const id = window.setInterval(poll, 5000);
    return () => window.clearInterval(id);
  }, [activeTab, selectedCorridorId]);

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
      <AmbientBackground />
      <header className="topbar command-bar">
        <div className="command-brand">
          <strong>ZEROVIS</strong>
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

      {activeTab === "copilot" && (
        <DriverCopilotView
          corridorId={selectedCorridorId}
          onSelectCorridor={setSelectedCorridorId}
          selectedDestination={selectedDestination}
          onSelectDestination={handleSelectDestination}
          routeData={routeData}
          safeStops={safeStops}
          satelliteWeather={satelliteWeather}
          routeWeatherZones={routeWeatherZones}
          nearbyDestinations={nearbyDestinations}
          isPlanning={isPlanningRoute}
          segments={simulation.geohashSegments}
          risk={risk}
          recommendedSpeed={recommendedSpeedKmh}
          visibilityMeters={visibilityMeters}
          activeGeohash={activeGeohash}
          activeVehicleCount={vehicles.length}
          falsePositiveSuppressed={simulation.falsePositiveSuppressed}
          armed={armed}
          onToggleArm={handleToggleArm}
          language={language}
          onSelectLanguage={setLanguage}
          gpsState={gpsState}
          onOpenRouteTab={() => setActiveTab("route")}
          onVoiceTelemetry={handleVoiceTelemetry}
          voiceSettings={voiceSettings}
          onToggleVoiceGuidance={setVoiceGuidanceEnabled}
          backendStatus={backendStatus}
          getLastSpokenAlertKey={getLastSpokenAlertKey}
          setLastSpokenAlertKey={setLastSpokenAlertKey}
          notificationSettings={settings.notifications}
          onHistoryUpdated={setNotificationHistory}
          installPromptEvent={installPromptEvent}
          onClearInstallPrompt={() => setInstallPromptEvent(null)}
        />
      )}

      {activeTab === "route" && (
        <RoutePlannerView
          corridorId={selectedCorridorId}
          onSelectCorridor={setSelectedCorridorId}
          selectedDestination={selectedDestination}
          onSelectDestination={handleSelectDestination}
          routeData={routeData}
          safeStops={safeStops}
          satelliteWeather={satelliteWeather}
          routeWeatherZones={routeWeatherZones}
          nearbyDestinations={nearbyDestinations}
          gpsPosition={gpsState.position}
          segments={simulation.geohashSegments}
          risk={risk}
          onSwitchToCopilot={() => setActiveTab("copilot")}
        />
      )}

      {activeTab === "demo" && (
        <>
          <section className="mission-grid view-enter">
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

          <div
            ref={dockRevealRef}
            data-reveal={dockVisible ? "visible" : "hidden"}
            className="tactical-dock"
          >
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
            voiceSettings={voiceSettings}
            onToggleVoiceGuidance={setVoiceGuidanceEnabled}
            backendStatus={backendStatus}
            getLastSpokenAlertKey={getLastSpokenAlertKey}
            setLastSpokenAlertKey={setLastSpokenAlertKey}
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

          <footer
            ref={footerRevealRef}
            data-reveal={footerVisible ? "visible" : "hidden"}
            className="footer"
          >
            <span>ZEROVIS · EXPRESSWAY VISIBILITY &amp; SAFETY SYSTEM</span>
            <span>CORRIDOR / LIVE MESH</span>
          </footer>
        </>
      )}

      {activeTab === "settings" && (
        <SettingsView
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onResetSettings={handleResetSettings}
          onClearTripData={handleClearTripData}
          gpsState={gpsState}
          notificationHistory={notificationHistory}
          onHistoryUpdated={setNotificationHistory}
          onClearHistory={async () => {
            await clearNotificationHistory();
            setNotificationHistory([]);
          }}
          installPromptEvent={installPromptEvent}
          isStandalone={standaloneMode}
          onClearInstallPrompt={() => setInstallPromptEvent(null)}
        />
      )}

      <nav className="bottom-nav-bar" aria-label="Primary navigation">
        <button
          type="button"
          className={`bottom-nav-btn ${activeTab === "copilot" ? "active" : ""}`}
          onClick={() => setActiveTab("copilot")}
        >
          <span className="nav-icon" aria-hidden="true">
            🛣
          </span>
          <span>Co-Pilot</span>
        </button>

        <button
          type="button"
          className={`bottom-nav-btn ${activeTab === "route" ? "active" : ""}`}
          onClick={() => setActiveTab("route")}
        >
          <span className="nav-icon" aria-hidden="true">
            🧭
          </span>
          <span>Route</span>
        </button>

        <button
          type="button"
          className={`bottom-nav-btn ${activeTab === "demo" ? "active" : ""}`}
          onClick={() => setActiveTab("demo")}
        >
          <span className="nav-icon" aria-hidden="true">
            ◈
          </span>
          <span>Demo &amp; AWS</span>
        </button>

        <button
          type="button"
          className={`bottom-nav-btn ${activeTab === "settings" ? "active" : ""}`}
          onClick={() => setActiveTab("settings")}
        >
          <span className="nav-icon nav-icon-svg" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 .99-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51.99H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </span>
          <span>Settings</span>
        </button>
      </nav>
    </main>
  );
}

export default App;
