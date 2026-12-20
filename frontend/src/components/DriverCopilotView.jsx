import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CORRIDOR_CATALOG,
  HMV_FOG_GUIDELINES,
  getRegionalDestinations,
  snapStopsToRoute,
} from "../data/corridorRoutes";
import { requestVoiceAlert } from "../services/apiClient";
import {
  FREIGHT_DESTINATIONS,
  encodeGeohash6,
  fetchHighwayRoute,
  searchPlaces,
} from "../services/routingAndMapService";
import {
  LocalDriverAudioPreview,
  POLLY_VOICE_PROFILES,
  isPlayablePollyAudio,
} from "../services/voiceHudService";
import CorridorMapView from "./CorridorMapView";

function getCurrentTimeOfDay(language) {
  const hr = new Date().getHours();
  if (language === "HI") {
    if (hr < 7) return "तड़के सुबह";
    if (hr < 12) return "सुबह";
    if (hr < 17) return "दोपहर";
    if (hr < 21) return "शाम";
    return "रात";
  }
  if (hr < 7) return "early morning";
  if (hr < 12) return "morning";
  if (hr < 17) return "afternoon";
  if (hr < 21) return "evening";
  return "night";
}

function computeBearingDeg(p1, p2) {
  if (!p1 || !p2) return 0;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLon = toRad(p2[0] - p1[0]);
  const lat1 = toRad(p1[1]);
  const lat2 = toRad(p2[1]);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/**
 * Primary Truck & Heavy-Vehicle Driver Co-Pilot Screen.
 * Starts with destination selection -> real OSRM route + Open-Meteo satellite fog + Overpass safe stops.
 */
export default function DriverCopilotView({
  corridorId,
  onSelectCorridor,
  selectedDestination,
  onSelectDestination,
  routeData,
  safeStops = [],
  satelliteWeather,
  routeWeatherZones = [],
  nearbyDestinations,
  isPlanning = false,
  segments,
  risk,
  recommendedSpeed,
  visibilityMeters,
  activeGeohash,
  activeVehicleCount,
  falsePositiveSuppressed,
  armed,
  onToggleArm,
  language,
  onSelectLanguage,
  gpsState,
  onOpenRouteTab,
  onVoiceTelemetry,
  installPromptEvent,
  onClearInstallPrompt,
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState(FREIGHT_DESTINATIONS);
  const [rerouteCoords, setRerouteCoords] = useState(null);
  const [driveMode, setDriveMode] = useState("PLAN"); // PLAN | LIVE | SIM
  const [simPatchLevel, setSimPatchLevel] = useState("PATCHY_FOG"); // PATCHY_FOG | PILEUP_RISK
  const [simProgress, setSimProgress] = useState(0); // 0..1
  const [simPausedStop, setSimPausedStop] = useState(null);
  const [simPosition, setSimPosition] = useState(null);
  const [simHeading, setSimHeading] = useState(0);
  const [simGeohash, setSimGeohash] = useState(null);
  const [notifPerm, setNotifPerm] = useState(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );

  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceError, setVoiceError] = useState(null);
  const audioRef = useRef(null);
  const voiceReqTokenRef = useRef(0);
  const isMountedRef = useRef(true);
  const lastRoutedOriginRef = useRef("");
  const visitedStopIndicesRef = useRef(new Set());
  const simRerouteDoneRef = useRef(false);
  const simPausedUntilRef = useRef(0);
  const mapShellRef = useRef(null);
  const triggerVoiceRef = useRef(null);
  const lastNotifiedRiskRef = useRef("CLEAR");

  const corridor =
    CORRIDOR_CATALOG[corridorId] || CORRIDOR_CATALOG["yamuna-expressway"];

  const regionalDefaults = useMemo(() => {
    if (nearbyDestinations && nearbyDestinations.length > 0) {
      return nearbyDestinations;
    }
    const pos = gpsState.position;
    if (pos) {
      return getRegionalDestinations(pos.lat, pos.lon) || FREIGHT_DESTINATIONS;
    }
    return FREIGHT_DESTINATIONS;
  }, [nearbyDestinations, gpsState.position]);

  // Debounced Nominatim destination search (defaults to dynamic nearby routes)
  useEffect(() => {
    if (selectedDestination) return undefined;
    if (searchQuery.trim().length < 2) {
      setSearchResults(regionalDefaults);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void searchPlaces(searchQuery).then(setSearchResults);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchQuery, selectedDestination, regionalDefaults]);

  const handleSelectDestination = useCallback(
    async (dest) => {
      setRerouteCoords(null);
      if (gpsState.position) {
        lastRoutedOriginRef.current = `${gpsState.position.lat.toFixed(3)},${gpsState.position.lon.toFixed(3)}`;
      }
      await onSelectDestination?.(dest);
    },
    [gpsState.position, onSelectDestination]
  );

  // Re-route automatically ONLY in PLAN mode if live GPS locks after destination was picked
  useEffect(() => {
    if (driveMode !== "PLAN" || !selectedDestination || !gpsState.position) return;
    const key = `${gpsState.position.lat.toFixed(3)},${gpsState.position.lon.toFixed(3)}`;
    if (lastRoutedOriginRef.current !== key) {
      void handleSelectDestination(selectedDestination);
    }
  }, [driveMode, gpsState.position, selectedDestination, handleSelectDestination]);

  const getEngine = useCallback(() => {
    if (!audioRef.current) {
      audioRef.current = new LocalDriverAudioPreview();
    }
    return audioRef.current;
  }, []);

  const isDriving = driveMode !== "PLAN";
  const effectiveGeohash = simGeohash || activeGeohash;

  // Real live risk from Vehicle Mesh + Open-Meteo Satellite + NOAA METAR (never fake in PLAN/LIVE)
  const satRisk = satelliteWeather?.satelliteFogRisk || "CLEAR";
  const metarScore = Number(satelliteWeather?.metar?.metarScore || 0);
  const liveMapRisk =
    risk === "PILEUP_RISK"
      ? "PILEUP_RISK"
      : risk === "PATCHY_FOG" ||
          satRisk === "DENSE_FOG_ADVISORY" ||
          satRisk === "PATCHY_FOG" ||
          metarScore >= 0.35
        ? "PATCHY_FOG"
        : "CLEAR";

  const effectiveRisk = useMemo(() => {
    if (driveMode === "SIM") {
      if (simPatchLevel === "PILEUP_RISK") {
        if (simProgress >= 0.58 && simProgress < 0.84) return "PILEUP_RISK";
        if (simProgress >= 0.32 && simProgress < 0.58) return "PATCHY_FOG";
        return "CLEAR";
      }
      if (simProgress >= 0.32 && simProgress < 0.58) return "PATCHY_FOG";
      return "CLEAR";
    }
    return liveMapRisk;
  }, [driveMode, simProgress, simPatchLevel, liveMapRisk]);

  // Trigger real PWA Notification when fog hazard escalates and permission is granted
  const firePwaNotification = useCallback(
    async (title, body) => {
      if (typeof window === "undefined" || typeof Notification === "undefined") return;
      if (Notification.permission !== "granted") return;
      try {
        const reg = await navigator.serviceWorker?.getRegistration?.();
        if (reg && typeof reg.showNotification === "function") {
          await reg.showNotification(title, {
            body,
            icon: "/icons/icon-192.png",
            badge: "/icons/icon-192.png",
            tag: "zerovis-fog-alert",
          });
          return;
        }
        new Notification(title, { body, icon: "/icons/icon-192.png" });
      } catch {
        // Ignore if browser blocks background notification in current state
      }
    },
    []
  );

  useEffect(() => {
    if (effectiveRisk === "CLEAR") {
      lastNotifiedRiskRef.current = "CLEAR";
      return;
    }
    if (lastNotifiedRiskRef.current !== effectiveRisk) {
      lastNotifiedRiskRef.current = effectiveRisk;
      void firePwaNotification(
        effectiveRisk === "PILEUP_RISK"
          ? "ZeroVis: Severe Pile-up Risk Ahead"
          : "ZeroVis: Patchy Fog Ahead",
        `Slow to ${effectiveRisk === "PILEUP_RISK" ? 25 : 45} km/h on ${selectedDestination?.name || corridor.name}.`
      );
    }
  }, [effectiveRisk, firePwaNotification, selectedDestination?.name, corridor.name]);

  const handleEnablePwaAlerts = async () => {
    if (typeof Notification === "undefined") return;
    const result = await Notification.requestPermission();
    setNotifPerm(result);
    if (result === "granted") {
      void firePwaNotification(
        "ZeroVis Fog Alerts Active",
        "You will receive hands-free & push warnings for fog pockets ahead."
      );
    }
  };

  const handleInstallPwa = async () => {
    if (!installPromptEvent) return;
    try {
      await installPromptEvent.prompt();
      onClearInstallPrompt?.();
    } catch {
      // Ignore prompt dismissal
    }
  };

  const guidelines = HMV_FOG_GUIDELINES[effectiveRisk] || HMV_FOG_GUIDELINES.CLEAR;
  const hmvSafeSpeed = Math.min(recommendedSpeed || 60, guidelines.safeSpeedKmph);

  const triggerAlertVoice = useCallback(async () => {
    const reqToken = ++voiceReqTokenRef.current;
    const engine = getEngine();
    const profile = POLLY_VOICE_PROFILES[language] || POLLY_VOICE_PROFILES.EN;
    const timeOfDay = getCurrentTimeOfDay(language);
    const locationName = selectedDestination?.name || corridor.name;

    setVoiceError(null);

    try {
      const resp = await requestVoiceAlert({
        corridorId,
        geohash: activeGeohash,
        state: effectiveRisk,
        language: profile.languageCode,
        distanceMeters: visibilityMeters > 0 ? Math.max(50, visibilityMeters) : 400,
        recommendedSpeedKmph: Math.max(1, Math.min(250, hmvSafeSpeed)),
        locationName,
        timeOfDay,
      });

      if (!isMountedRef.current || voiceReqTokenRef.current !== reqToken) {
        return;
      }

      if (!isPlayablePollyAudio(resp)) {
        engine.stop();
        setIsSpeaking(false);
        const msg =
          "Amazon Polly returned placeholder/mock audio (no playable MP3). Configure AWS Polly credentials for spoken alerts.";
        setVoiceError(msg);
        onVoiceTelemetry?.({
          voiceStatus: "MOCK",
          voiceId: resp?.voiceId || null,
          voiceLatencyMs: resp?.latencyMs ?? null,
          voiceCached: Boolean(resp?.cached),
          voiceError: msg,
        });
        return;
      }

      const playResult = await engine.playAudioBase64({
        audioBase64: resp.audioBase64,
        risk: effectiveRisk,
        onStateChange: (speakingNow) => {
          if (isMountedRef.current) {
            setIsSpeaking(speakingNow);
          }
        },
      });

      if (
        !isMountedRef.current ||
        voiceReqTokenRef.current !== reqToken ||
        playResult === "cancelled"
      ) {
        return;
      }

      setVoiceError(null);
      onVoiceTelemetry?.({
        voiceStatus: "CONNECTED",
        voiceId: resp.voiceId || "Kajal",
        voiceLatencyMs: resp.latencyMs,
        voiceCached: Boolean(resp.cached),
        voiceError: null,
      });
    } catch (err) {
      if (!isMountedRef.current || voiceReqTokenRef.current !== reqToken) {
        return;
      }
      engine.stop();
      setIsSpeaking(false);
      const msg =
        err?.message ||
        "Amazon Polly synthesis failed. Verify backend API connectivity and AWS credentials.";
      setVoiceError(`Polly voice alert unavailable: ${msg}`);
      onVoiceTelemetry?.({
        voiceStatus: "ERROR",
        voiceId: null,
        voiceLatencyMs: null,
        voiceCached: false,
        voiceError: msg,
      });
    }
  }, [
    activeGeohash,
    corridor.name,
    corridorId,
    effectiveRisk,
    getEngine,
    hmvSafeSpeed,
    language,
    onVoiceTelemetry,
    selectedDestination?.name,
    visibilityMeters,
  ]);

  const spokenKeysRef = useRef(new Set());
  const simPatchLevelRef = useRef(simPatchLevel);
  const safeStopsRef = useRef(safeStops);
  const corridorHavensRef = useRef(corridor.safeHavens);

  useEffect(() => {
    simPatchLevelRef.current = simPatchLevel;
  }, [simPatchLevel]);

  useEffect(() => {
    safeStopsRef.current = safeStops;
  }, [safeStops]);

  useEffect(() => {
    corridorHavensRef.current = corridor.safeHavens;
  }, [corridor.safeHavens]);

  useEffect(() => {
    triggerVoiceRef.current = triggerAlertVoice;
  }, [triggerAlertVoice]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      voiceReqTokenRef.current += 1;
      audioRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (!armed) {
      voiceReqTokenRef.current += 1;
      spokenKeysRef.current.clear();
      getEngine().stop();
      setIsSpeaking(false);
      setVoiceError(null);
      return;
    }
    const key = `${effectiveRisk}:${language}`;
    if (
      (effectiveRisk === "PILEUP_RISK" || effectiveRisk === "PATCHY_FOG") &&
      !spokenKeysRef.current.has(key)
    ) {
      spokenKeysRef.current.add(key);
      void triggerVoiceRef.current?.();
    }
  }, [armed, effectiveRisk, language, getEngine]);

  const scrollToMapTop = () => {
    try {
      if (typeof window !== "undefined" && typeof window.scrollTo === "function") {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
      if (typeof mapShellRef.current?.scrollIntoView === "function") {
        mapShellRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } catch {
      // Ignore in headless jsdom
    }
  };

  const handleStartLiveDrive = () => {
    setDriveMode("LIVE");
    setRerouteCoords(null);
    gpsState.startGps();
    if (!armed) {
      getEngine().ensureAudioContext();
      onToggleArm();
    }
    scrollToMapTop();
  };

  const handleStartSimDrive = () => {
    setDriveMode("SIM");
    simProgressRef.current = 0;
    simPausedUntilRef.current = 0;
    setSimProgress(0);
    setSimPausedStop(null);
    setRerouteCoords(null);
    visitedStopIndicesRef.current.clear();
    simRerouteDoneRef.current = false;
    if (!armed) {
      getEngine().ensureAudioContext();
      onToggleArm();
    }
    scrollToMapTop();
  };

  const handleEndDrive = () => {
    setDriveMode("PLAN");
    simProgressRef.current = 0;
    simPausedUntilRef.current = 0;
    setSimProgress(0);
    setSimPausedStop(null);
    setSimPosition(null);
    setSimGeohash(null);
    setRerouteCoords(null);
    if (armed) {
      getEngine().stop();
      setIsSpeaking(false);
      onToggleArm();
    }
  };

  const simProgressRef = useRef(0);

  const isSpeakingRef = useRef(false);
  const simTickCountRef = useRef(0);
  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
  }, [isSpeaking]);

  const playSoftSimTick = useCallback(() => {
    try {
      const ctx = getEngine().ensureAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(380, now);
      gain.gain.setValueAtTime(0.0005, now);
      gain.gain.exponentialRampToValueAtTime(0.015, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.05);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.055);
    } catch {
      // Ignore if audio context unavailable
    }
  }, [getEngine]);

  // Smooth simulated truck drive along the actual OSRM route (waits at each snapped stop & voice alerts)
  useEffect(() => {
    if (driveMode !== "SIM" || !routeData?.coordinates?.length) return undefined;
    const coords = routeData.coordinates;
    const rawStops =
      safeStopsRef.current.length > 0
        ? safeStopsRef.current
        : corridorHavensRef.current;
    const orderedStops = snapStopsToRoute(rawStops, coords);

    const timer = window.setInterval(() => {
      if (Date.now() < simPausedUntilRef.current) return;
      if (isSpeakingRef.current) return;
      if (simPausedStop) setSimPausedStop(null);
      if (simProgressRef.current >= 1) return;

      simTickCountRef.current += 1;
      if (simTickCountRef.current % 12 === 0) {
        playSoftSimTick();
      }

      const prevProg = simProgressRef.current;
      let next = Math.min(1, prevProg + 0.0045);

      // Check if we reached any unvisited stop along the route and snap arrow right onto its pin
      const hitIdx = orderedStops.findIndex(
        (s, idx) =>
          !visitedStopIndicesRef.current.has(idx) && next >= s.routeFraction
      );
      if (hitIdx !== -1) {
        visitedStopIndicesRef.current.add(hitIdx);
        const stop = orderedStops[hitIdx];
        next = stop.routeFraction;
        simPausedUntilRef.current = Date.now() + 1800;
        setSimPausedStop(
          stop.type === "TOLL"
            ? `Stopping at ${stop.name}`
            : `Optional Stop: ${stop.name}`
        );
      }

      simProgressRef.current = next;
      setSimProgress(next);

      // Smooth linear interpolation between route vertices
      const exactIdx = next * (coords.length - 1);
      const idx = Math.min(coords.length - 2, Math.floor(exactIdx));
      const frac = exactIdx - idx;
      const p0 = coords[idx];
      const p1 = coords[idx + 1] || p0;

      if (p0 && p1) {
        const lon = p0[0] + (p1[0] - p0[0]) * frac;
        const lat = p0[1] + (p1[1] - p0[1]) * frac;
        setSimPosition({ lat, lon });
        setSimGeohash(encodeGeohash6(lat, lon));

        const lookAhead = coords[Math.min(coords.length - 1, idx + 4)] || p1;
        setSimHeading(computeBearingDeg([lon, lat], lookAhead));
      }

      // Auto-reroute to nearest safe bay / alternate diversion when severe PILEUP_RISK is hit
      if (
        simPatchLevelRef.current === "PILEUP_RISK" &&
        !simRerouteDoneRef.current &&
        next >= 0.58 &&
        p0
      ) {
        simRerouteDoneRef.current = true;
        const safeTarget = orderedStops[0];
        const divLon =
          typeof safeTarget?.lon === "number" ? safeTarget.lon : p0[0] + 0.025;
        const divLat =
          typeof safeTarget?.lat === "number" ? safeTarget.lat : p0[1] + 0.018;
        void fetchHighwayRoute(
          { lat: p0[1], lon: p0[0] },
          { lat: divLat, lon: divLon }
        ).then((alt) => {
          if (alt?.coordinates?.length >= 2) {
            setRerouteCoords(alt.coordinates);
          }
        });
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [driveMode, routeData]);

  const handleArmToggle = () => {
    const engine = getEngine();
    if (!armed) {
      engine.ensureAudioContext();
    } else {
      engine.stop();
      setIsSpeaking(false);
    }
    onToggleArm();
  };

  // Destination Onboarding Screen (prevents abrupt hardcoded corridor start)
  if (!selectedDestination) {
    return (
      <div className="onboarding-shell">
        <div className="onboarding-card">
          <span className="onboarding-kicker">ZEROVIS · HEAVY VEHICLE CO-PILOT</span>
          <h1 className="onboarding-title">Where are you heading?</h1>
          <p className="onboarding-sub">
            Select your destination to scan live satellite fog visibility, highway
            GeoHash alerts, and safe truck lay-bys along your route.
          </p>

          <div className="route-search-box">
            <span aria-hidden="true">⌕</span>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search destination (Agra, Lucknow, Panipat, Mathura...)"
              aria-label="Search destination"
            />
          </div>

          <div className="onboarding-gps-bar">
            <button
              type="button"
              className={`gps-toggle-btn ${gpsState.gpsEnabled ? "active" : ""}`}
              onClick={gpsState.toggleGps}
            >
              <span className="gps-dot" />
              {gpsState.gpsStatus === "LIVE"
                ? "ORIGIN GPS LOCKED"
                : gpsState.gpsStatus === "ACQUIRING"
                  ? "LOCKING ORIGIN GPS..."
                  : "USE MY LIVE GPS ORIGIN"}
            </button>
            <span className="onboarding-gps-note">
              {gpsState.gpsStatus === "DENIED"
                ? "GPS permission blocked (requires HTTPS)"
                : "OSRM + Open-Meteo Satellite + Overpass"}
            </span>
          </div>

          <div className="onboarding-dest-list">
            {searchResults.map((dest) => (
              <button
                key={dest.id}
                type="button"
                className="onboarding-dest-item"
                onClick={() => void handleSelectDestination(dest)}
              >
                <div>
                  <strong>{dest.name}</strong>
                  <span>{dest.subtitle}</span>
                </div>
                <span className="dest-go-arrow" aria-hidden="true">
                  →
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const stopList = safeStops.length > 0 ? safeStops : corridor.safeHavens;
  const snappedForBar = snapStopsToRoute(stopList, routeData?.coordinates || []);
  const nearestSafeHaven = snappedForBar[0] || stopList[0];

  const destShort =
    selectedDestination?.name?.split("(")[0].trim().split(" ")[0] || "Dest";
  const reportSegments = (() => {
    if (driveMode !== "SIM" && routeWeatherZones && routeWeatherZones.length > 0) {
      const bands = [
        { id: "z-start", start: 0, end: 0.25, risk: "CLEAR", fallback: "You" },
        ...routeWeatherZones.map((z, i) => ({
          id: `z-${i}`,
          start: z.startFrac,
          end: z.endFrac,
          risk: z.risk,
          fallback:
            i === routeWeatherZones.length - 1
              ? destShort
              : z.risk !== "CLEAR"
                ? "Fog Zone"
                : `Sec ${i + 1}`,
        })),
      ];
      const sliced = bands.slice(0, 4);
      return sliced.map((b, idx) => {
        const stopInBand = snappedForBar.find(
          (s) => s.routeFraction >= b.start && s.routeFraction < b.end
        );
        const label =
          idx === 0
            ? "You"
            : idx === sliced.length - 1
              ? b.risk !== "CLEAR"
                ? `${destShort} Fog`
                : destShort
              : stopInBand
                ? stopInBand.name.split(" ")[0]
                : b.fallback;
        return { id: b.id, risk: b.risk, label };
      });
    }

    const stop1 = snappedForBar[0];
    const stop2 = snappedForBar[1];
    return [
      { id: "s1", risk: "CLEAR", label: "You" },
      {
        id: "s2",
        risk: "CLEAR",
        label: stop1 ? stop1.name.split(" ")[0] : "Stop 1",
      },
      {
        id: "s3",
        risk: simPatchLevel === "PILEUP_RISK" ? "PILEUP_RISK" : "PATCHY_FOG",
        label: "Vehicle Fog",
      },
      {
        id: "s4",
        risk: "CLEAR",
        label: stop2 ? stop2.name.split(" ")[0] : destShort,
      },
    ];
  })();

  const statusTone =
    effectiveRisk === "PILEUP_RISK"
      ? "danger"
      : effectiveRisk === "PATCHY_FOG"
        ? "warn"
        : "clear";

  const navBannerText =
    driveMode === "SIM" && simProgress >= 1
      ? `Arrived at ${selectedDestination.name}`
      : simPausedStop
        ? simPausedStop
        : rerouteCoords
          ? "Severe Pileup Risk · Rerouting to Safe Bay"
          : effectiveRisk === "PILEUP_RISK"
            ? "Severe Vehicle Fog · Brake to 25 km/h"
            : effectiveRisk === "PATCHY_FOG"
              ? "Entering Patchy Vehicle Fog · Slow to 45 km/h"
              : "Continue on route · Hold ≤ 60 km/h";

  const simSpeedKmph =
    simPausedStop
      ? 0
      : effectiveRisk === "PILEUP_RISK"
        ? 24
        : effectiveRisk === "PATCHY_FOG"
          ? 42
          : 58;

  const avgTrafficSpeedKmph =
    routeData?.distanceKm && routeData?.durationMin > 0
      ? Math.round(routeData.distanceKm / (routeData.durationMin / 60))
      : null;
  const trafficSummary =
    avgTrafficSpeedKmph === null
      ? "Checking route..."
      : avgTrafficSpeedKmph >= 50
        ? `Free-Flow (~${avgTrafficSpeedKmph} km/h)`
        : avgTrafficSpeedKmph >= 30
          ? `Moderate (~${avgTrafficSpeedKmph} km/h)`
          : `Heavy Traffic (~${avgTrafficSpeedKmph} km/h)`;

  return (
    <div className="copilot-shell" ref={mapShellRef}>
      <CorridorMapView
        corridorId={corridorId}
        destination={selectedDestination}
        routeData={routeData}
        rerouteCoords={rerouteCoords}
        safeStops={safeStops}
        driverPosition={driveMode === "SIM" && simPosition ? simPosition : gpsState.position}
        headingDeg={driveMode === "SIM" ? simHeading : 0}
        isDriving={isDriving}
        simProgress={simProgress}
        navBannerText={navBannerText}
        risk={effectiveRisk}
        routePatchRisk={driveMode === "SIM" ? simPatchLevel : liveMapRisk}
        routeWeatherZones={driveMode === "SIM" ? [] : routeWeatherZones}
        visibilityMeters={visibilityMeters}
        kmMarker={gpsState.kmMarker}
        gpsStatus={gpsState.gpsStatus}
        activeVehicleCount={activeVehicleCount}
        onSelectCorridorTab={onOpenRouteTab}
      />

      <section
        className={`copilot-sheet tone-${statusTone}`}
        aria-label="Driver Co-Pilot Sheet"
      >
        <div className="sheet-handle" aria-hidden="true" />

        <div className="sheet-header">
          <div>
            <h1 className="sheet-title">{selectedDestination.name}</h1>
            {(routeData?.distanceKm || routeData?.durationMin) && (
              <p className="sheet-subtitle">
                {[
                  routeData?.distanceKm ? `${routeData.distanceKm} km` : null,
                  routeData?.durationMin ? `${routeData.durationMin} min` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>
          <div className="sheet-header-actions">
            {installPromptEvent && (
              <button
                type="button"
                className="change-dest-btn"
                onClick={() => void handleInstallPwa()}
              >
                📲 Install
              </button>
            )}
            <button
              type="button"
              className={`change-dest-btn ${notifPerm === "granted" ? "notif-on" : ""}`}
              onClick={() => void handleEnablePwaAlerts()}
              title="Enable browser/PWA fog notifications"
            >
              {notifPerm === "granted" ? "🔔 Alerts On" : "🔔 Alerts"}
            </button>
            <button
              type="button"
              className="change-dest-btn"
              onClick={() => void onSelectDestination?.(null)}
            >
              Change
            </button>
            <button
              type="button"
              className={`gps-toggle-btn ${gpsState.gpsEnabled ? "active" : ""}`}
              onClick={gpsState.toggleGps}
            >
              <span className="gps-dot" />
              {gpsState.gpsStatus === "LIVE"
                ? "LIVE GPS"
                : gpsState.gpsStatus === "ACQUIRING"
                  ? "LOCKING..."
                  : "START GPS"}
            </button>
          </div>
        </div>

        {/* Fog Data Sources: Vehicle Mesh (Simulated vs Live) + Open-Meteo Satellite */}
        <div className="fog-sources-card">
          <div className="fog-source-row">
            <span className="fog-source-label">
              🚛 Vehicle Mesh (GeoHash #{effectiveGeohash} ·{" "}
              {driveMode === "SIM" ? "Simulated" : "Demo/Live"}):
            </span>
            <strong>
              {effectiveRisk === "PILEUP_RISK"
                ? `${Math.max(3, activeVehicleCount || 3)} Trucks Braking · PILEUP RISK`
                : effectiveRisk === "PATCHY_FOG"
                  ? `${Math.max(2, activeVehicleCount || 2)} Slow Vehicles · PATCHY FOG`
                  : "0 Trucks Braking · CLEAR"}
            </strong>
          </div>

          {satelliteWeather && (
            <>
              <div className="fog-source-row">
                <span className="fog-source-label">
                  🛰 Satellite &amp; WMO (Open-Meteo):
                </span>
                <strong>
                  {satelliteWeather.weatherCode !== undefined &&
                  satelliteWeather.weatherCode !== null
                    ? `WMO ${satelliteWeather.weatherCode} · `
                    : ""}
                  {satelliteWeather.visibilityMeters !== null
                    ? `${(satelliteWeather.visibilityMeters / 1000).toFixed(1)} km vis`
                    : "Active"}
                  {satelliteWeather.dewPointSpreadC !== undefined
                    ? ` · Dew ${satelliteWeather.dewPointSpreadC}°C`
                    : ""}
                  {` · ${satRisk.replaceAll("_", " ")}`}
                </strong>
              </div>

              {satelliteWeather.metar?.available && (
                <div className="fog-source-row">
                  <span className="fog-source-label">
                    🛫 Ground METAR ({satelliteWeather.metar.stationIcao}):
                  </span>
                  <strong>
                    {satelliteWeather.metar.wxString || "CLR"}
                    {satelliteWeather.metar.visibilityMeters !== null &&
                    satelliteWeather.metar.visibilityMeters !== undefined
                      ? ` · ${(satelliteWeather.metar.visibilityMeters / 1000).toFixed(1)} km`
                      : ""}
                    {satelliteWeather.metar.dewPointC !== undefined &&
                    satelliteWeather.metar.dewPointC !== null
                      ? ` · Dew ${satelliteWeather.metar.dewPointC}°C`
                      : ""}
                  </strong>
                </div>
              )}
            </>
          )}

          <div className="fog-source-row">
            <span className="fog-source-label">
              🚗 Live Route Traffic (OSRM):
            </span>
            <strong>{trafficSummary}</strong>
          </div>

          {driveMode === "SIM" && (
            <div className="fog-preview-row">
              <span>Sim Patch Severity &amp; Voice Alert:</span>
              <div className="sim-level-pills">
                <button
                  type="button"
                  className={`sim-pill ${simPatchLevel === "PATCHY_FOG" ? "active-warn" : ""}`}
                  onClick={() => setSimPatchLevel("PATCHY_FOG")}
                >
                  Yellow (Patchy)
                </button>
                <button
                  type="button"
                  className={`sim-pill ${simPatchLevel === "PILEUP_RISK" ? "active-danger" : ""}`}
                  onClick={() => setSimPatchLevel("PILEUP_RISK")}
                >
                  Red (Severe)
                </button>
              </div>
            </div>
          )}
        </div>

        {isPlanning && (
          <div className="copilot-suppressed-pill">
            Calculating OSRM highway route &amp; scanning Open-Meteo satellite fog...
          </div>
        )}

        {falsePositiveSuppressed && (
          <div className="copilot-suppressed-pill">
            1 parked vehicle ignored — corridor remains CLEAR (no false alarm)
          </div>
        )}

        {/* Segmented Road Report Bar with Labeled Stops */}
        <div className="road-report-block">
          <div className="road-report-label-row">
            <button type="button" className="road-report-link" onClick={onOpenRouteTab}>
              Road Report ({stopList.length} stops) ›
            </button>
            <span className={`road-status-tag tone-${statusTone}`}>
              {effectiveRisk === "PILEUP_RISK"
                ? "VEHICLE FOG · PILEUP RISK"
                : effectiveRisk === "PATCHY_FOG"
                  ? "PATCHY VEHICLE FOG"
                  : "CLEAR ROUTE"}
            </span>
          </div>

          <div
            className="road-report-track"
            role="img"
            aria-label={`Corridor status: ${effectiveRisk}`}
          >
            <span className="track-origin-dot" />
            <div className="track-segments">
              {reportSegments.map((seg, idx) => {
                const segRisk = seg.state || seg.risk || "CLEAR";
                return (
                  <div key={seg.id || seg.geohash || idx} className="track-seg-col">
                    <span className={`track-seg seg-${segRisk.toLowerCase()}`} />
                    <span className="track-seg-label">{seg.label || `S${idx + 1}`}</span>
                  </div>
                );
              })}
            </div>
            <span className="track-dest-pin" aria-hidden="true">
              🏁
            </span>
          </div>
        </div>

        {/* Plan View vs Active Driving Mode */}
        {!isDriving ? (
          <>
            <div className="copilot-speed-row">
              <div className="speed-card-primary">
                <span className="speed-card-label">ROUTE SAFE SPEED</span>
                <div className="speed-card-num">
                  <strong className={`tone-${statusTone}`}>{hmvSafeSpeed}</strong>
                  <small>KM/H</small>
                </div>
                <span className="speed-card-sub">
                  {guidelines.ruleSource} · Stop ~{guidelines.stoppingDistanceM} m
                </span>
              </div>

              <div className="speed-card-live">
                <span className="speed-card-label">TRIP SUMMARY</span>
                <div className="speed-card-num small">
                  <strong>{routeData?.durationMin ?? "--"}</strong>
                  <small>MIN</small>
                </div>
                <span className="speed-card-sub">
                  {routeData?.distanceKm ? `${routeData.distanceKm} km` : "-- km"}
                </span>
              </div>
            </div>

            <div className="copilot-cta-row">
              <button
                type="button"
                className="copilot-start-drive-cta"
                onClick={handleStartLiveDrive}
              >
                ▶ Start Live GPS
              </button>
              <button
                type="button"
                className="copilot-sim-drive-cta"
                onClick={handleStartSimDrive}
              >
                🚛 Simulate Drive
              </button>
            </div>
          </>
        ) : (
          <>
            {/* Giant Speed & Official YEIDA/MoRTH HMV Stopping Distance */}
            <div className="copilot-speed-row">
              <div className="speed-card-primary">
                <span className="speed-card-label">HMV SAFE SPEED LIMIT</span>
                <div className="speed-card-num">
                  <strong className={`tone-${statusTone}`}>{hmvSafeSpeed}</strong>
                  <small>KM/H</small>
                </div>
                <span className="speed-card-sub">
                  {guidelines.ruleSource} · Stop ~{guidelines.stoppingDistanceM} m
                </span>
              </div>

              <div className="speed-card-live">
                <span className="speed-card-label">
                  {driveMode === "SIM" ? "SIM TRUCK SPEED" : "YOUR SPEED"}
                </span>
                <div className="speed-card-num small">
                  <strong>
                    {driveMode === "SIM"
                      ? simSpeedKmph
                      : gpsState.currentSpeedKmph !== null
                        ? gpsState.currentSpeedKmph
                        : 0}
                  </strong>
                  <small>KM/H</small>
                </div>
                <span className="speed-card-sub">
                  {driveMode === "SIM"
                    ? `GeoHash #${effectiveGeohash} · ${Math.round(simProgress * 100)}%`
                    : gpsState.gpsStatus === "LIVE"
                      ? `KM ${gpsState.kmMarker}`
                      : "Acquiring GPS..."}
                </span>
              </div>
            </div>

            {/* MoRTH / YEIDA Action Cards */}
            <div className="copilot-overview-section">
              <div className="overview-header">
                <span>Heavy-Vehicle Protocol</span>
                <span>{visibilityMeters} m Sightline</span>
              </div>

              <div className="overview-cards-row">
                <div className={`action-card tone-${statusTone}`}>
                  <span className="action-step">1. Speed</span>
                  <span className="action-icon" aria-hidden="true">
                    {effectiveRisk === "PILEUP_RISK"
                      ? "⬇"
                      : effectiveRisk === "PATCHY_FOG"
                        ? "⚠"
                        : "⬆"}
                  </span>
                  <strong>{guidelines.speedAction}</strong>
                </div>

                <div className="action-card">
                  <span className="action-step">2. Lights</span>
                  <span className="action-icon" aria-hidden="true">
                    💡
                  </span>
                  <strong>{guidelines.lightAction}</strong>
                </div>

                {nearestSafeHaven && (
                  <div className="action-card">
                    <span className="action-step">3. Safe Bay</span>
                    <span className="action-icon" aria-hidden="true">
                      🚛
                    </span>
                    <strong>{nearestSafeHaven.name}</strong>
                  </div>
                )}
              </div>
            </div>

            {voiceError && (
              <div className="api-error-text" role="alert">
                {voiceError}
              </div>
            )}

            {/* Primary Hands-Free Voice Co-Pilot Controls */}
            <div className="copilot-cta-row">
              <div className="copilot-lang-toggle" role="group" aria-label="Voice language">
                <button
                  type="button"
                  className={language === "HI" ? "selected" : ""}
                  onClick={() => onSelectLanguage("HI")}
                >
                  हिंदी
                </button>
                <button
                  type="button"
                  className={language === "EN" ? "selected" : ""}
                  onClick={() => onSelectLanguage("EN")}
                >
                  EN
                </button>
              </div>

              <button
                type="button"
                className={`copilot-arm-cta ${armed ? "armed" : ""} ${
                  isSpeaking ? "speaking" : ""
                }`}
                onClick={handleArmToggle}
              >
                {isSpeaking
                  ? "SPEAKING ALERT..."
                  : armed
                    ? "VOICE ARMED · HANDS-FREE ON"
                    : "ARM VOICE CO-PILOT"}
              </button>

              <button
                type="button"
                className="copilot-test-btn"
                disabled={!armed}
                onClick={() => void triggerAlertVoice()}
                title={armed ? "Hear current Polly voice alert" : "Arm voice first"}
              >
                ▶
              </button>

              <button
                type="button"
                className="copilot-end-btn"
                onClick={handleEndDrive}
                title="Return to Route Plan"
              >
                End
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
