/**
 * Frontend Demo Scenario & Corridor Definitions
 * ---------------------------------------------------------------------------
 * IMPORTANT: All telemetry, GeoHash visibility, and vehicle coordinates in
 * this file are simulated frontend demo data for Member 4 visualization.
 * They are NOT live road sensor readings or AWS backend outputs.
 */

export const DEFAULT_CORRIDOR_ID = "yamuna-expressway";

// Yamuna Expressway KM 42.5 coordinates (maps identically to GeoHash-6 cell #ttnf8v)
export const CORRIDOR_TELEMETRY_ORIGIN = {
  lat: 28.594666,
  lon: 77.03064,
};

export const DATA_PROVENANCE = {
  mode: "LIVE_CORRIDOR_INTEGRATION",
  label: "LIVE API",
  isLiveSensorData: false,
};

export const RISK_LEVELS = {
  CLEAR: {
    code: "CLEAR",
    label: "CLEAR",
    color: "#22c55e",
    bgTint: "rgba(34, 197, 94, 0.14)",
    borderTint: "rgba(34, 197, 94, 0.62)",
    description: "Nominal corridor visibility",
  },
  PATCHY_FOG: {
    code: "PATCHY_FOG",
    label: "PATCHY_FOG",
    color: "#f59e0b",
    bgTint: "rgba(245, 158, 11, 0.16)",
    borderTint: "rgba(245, 158, 11, 0.78)",
    description: "Localized fog pocket / stationary hazard",
  },
  PILEUP_RISK: {
    code: "PILEUP_RISK",
    label: "PILEUP_RISK",
    color: "#ef4444",
    bgTint: "rgba(239, 68, 68, 0.18)",
    borderTint: "rgba(239, 68, 68, 0.82)",
    description: "Zero-visibility black-fog convoy hazard",
  },
};

export const CORRIDOR_GEOHASH_SEGMENTS = [
  { id: "ttnf8u", kmRange: "KM 42.0–42.5", label: "Sector A", startPct: 0, endPct: 25, lat: 28.589172, lon: 77.03064 },
  { id: "ttnf8v", kmRange: "KM 42.5–43.0", label: "Sector B", startPct: 25, endPct: 50, lat: 28.594666, lon: 77.03064 },
  { id: "ttnf8y", kmRange: "KM 43.0–43.5", label: "Sector C", startPct: 50, endPct: 75, lat: 28.600159, lon: 77.03064 },
  { id: "ttnf8z", kmRange: "KM 43.5–44.0", label: "Sector D", startPct: 75, endPct: 100, lat: 28.605652, lon: 77.03064 },
];

export function getCoordsForGeohash(geohash) {
  const seg = CORRIDOR_GEOHASH_SEGMENTS.find((s) => s.id === geohash);
  return seg
    ? { lat: seg.lat, lon: seg.lon }
    : CORRIDOR_TELEMETRY_ORIGIN;
}

function easeOutCubic(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

const BRAKE_DECEL_DURATION_SEC = 1.65;

export const SCENARIOS = {
  NORMAL: {
    id: "NORMAL",
    displayName: "CORRIDOR NOMINAL",
    shortLabel: "RESET CORRIDOR",
    risk: "CLEAR",
    visibilityMeters: 500,
    recommendedSpeedKmh: 90,
    fogZones: [],
    affectedGeohashes: [],
    vehicles: [
      {
        id: "V-101",
        tag: "SEDAN",
        lane: 1,
        position: 14,
        speedPctPerTick: 0.28,
        speedKmh: 92,
        state: "MOVING",
        isConvoy: false,
      },
      {
        id: "V-102",
        tag: "SUV",
        lane: 2,
        position: 44,
        speedPctPerTick: 0.21,
        speedKmh: 76,
        state: "MOVING",
        isConvoy: false,
      },
      {
        id: "V-103",
        tag: "CARGO TRUCK",
        lane: 3,
        position: 74,
        speedPctPerTick: 0.15,
        speedKmh: 62,
        state: "MOVING",
        isConvoy: false,
      },
    ],
  },

  "SINGLE VEHICLE": {
    id: "SINGLE VEHICLE",
    displayName: "FALSE POSITIVE SUPPRESSED",
    shortLabel: "01 / SINGLE PARKED CAR",
    risk: "CLEAR",
    visibilityMeters: 500,
    recommendedSpeedKmh: 90,
    fogZones: [],
    affectedGeohashes: [],
    vehicles: [
      {
        id: "V-204",
        tag: "PARKED CAR",
        lane: 2,
        position: 37,
        speedPctPerTick: 0,
        speedKmh: 0,
        state: "STOPPED",
        isConvoy: false,
      },
    ],
  },

  "BLACK FOG CONVOY": {
    id: "BLACK FOG CONVOY",
    displayName: "BLACK-FOG CONVOY",
    shortLabel: "02 / BLACK-FOG CONVOY",
    risk: "PILEUP_RISK",
    visibilityMeters: 20,
    recommendedSpeedKmh: 25,
    fogZones: [{ startPct: 25, widthPct: 50, intensity: "black" }],
    affectedGeohashes: ["ttnf8v", "ttnf8y"],
    vehicles: [
      {
        id: "V-301",
        tag: "LEAD TRUCK",
        lane: 2,
        position: 43,
        initialSpeedPctPerTick: 0.21,
        speedPctPerTick: 0.012,
        initialSpeedKmh: 84,
        speedKmh: 8,
        state: "MOVING",
        isConvoy: true,
      },
      {
        id: "V-302",
        tag: "CONVOY SUV",
        lane: 2,
        position: 27,
        initialSpeedPctPerTick: 0.25,
        speedPctPerTick: 0.014,
        initialSpeedKmh: 92,
        speedKmh: 9,
        state: "MOVING",
        isConvoy: true,
      },
      {
        id: "V-303",
        tag: "CONVOY SEDAN",
        lane: 1,
        position: 34,
        initialSpeedPctPerTick: 0.23,
        speedPctPerTick: 0.015,
        initialSpeedKmh: 88,
        speedKmh: 10,
        state: "MOVING",
        isConvoy: true,
      },
      {
        id: "V-304",
        tag: "COACH BUS",
        lane: 3,
        position: 23,
        initialSpeedPctPerTick: 0.19,
        speedPctPerTick: 0.011,
        initialSpeedKmh: 78,
        speedKmh: 7,
        state: "MOVING",
        isConvoy: true,
      },
    ],
  },
};

export function getGeohashForPosition(positionPct) {
  const clamped = Math.max(0, Math.min(99.9, positionPct));
  const index = Math.min(
    CORRIDOR_GEOHASH_SEGMENTS.length - 1,
    Math.floor((clamped / 100) * CORRIDOR_GEOHASH_SEGMENTS.length)
  );
  return CORRIDOR_GEOHASH_SEGMENTS[index].id;
}

function deriveSegmentsAndActiveGeohash(scenarioConfig, vehicles, prevSegments = []) {
  const baseAffected = new Set(scenarioConfig.affectedGeohashes || []);
  const activeRisk = scenarioConfig.risk || "CLEAR";
  const prevScoreMap = new Map(
    (prevSegments || []).map((seg) => [seg.id, seg.consensusScore])
  );

  const geohashSegments = CORRIDOR_GEOHASH_SEGMENTS.map((segment) => {
    const vehiclesInCell = vehicles.filter((v) => v.geohash === segment.id);
    const hasHazardNode = vehiclesInCell.some(
      (v) => v.state === "STOPPED" || v.isConvoy
    );

    const isAffected =
      activeRisk !== "CLEAR" &&
      (baseAffected.has(segment.id) || hasHazardNode);

    const segRisk = isAffected ? activeRisk : "CLEAR";
    const segVisibility = isAffected ? scenarioConfig.visibilityMeters : 500;
    const prevScore = prevScoreMap.get(segment.id);

    return {
      ...segment,
      risk: segRisk,
      visibilityMeters: segVisibility,
      vehicleCount: vehiclesInCell.length,
      isAffected,
      isHighlighted: activeRisk === "CLEAR" || isAffected,
      consensusScore:
        isAffected && typeof prevScore === "number" ? prevScore : undefined,
    };
  });

  const priorityVehicle =
    vehicles.find((v) => v.state === "STOPPED") ||
    vehicles.find((v) => v.isConvoy) ||
    vehicles[0];

  const activeGeohash =
    (activeRisk !== "CLEAR" && scenarioConfig.affectedGeohashes?.[0]) ||
    priorityVehicle?.geohash ||
    CORRIDOR_GEOHASH_SEGMENTS[0].id;

  return { geohashSegments, activeGeohash };
}

/**
 * Creates a complete, synchronized React simulation state for a scenario.
 */
export function createSimulationState(scenarioKey = "NORMAL") {
  const config = SCENARIOS[scenarioKey] || SCENARIOS.NORMAL;
  const vehicles = config.vehicles.map((v) => {
    const startSpeedKmh = v.initialSpeedKmh ?? v.speedKmh;
    const isHardBraking =
      typeof v.initialSpeedKmh === "number" &&
      v.initialSpeedKmh - v.speedKmh > 25;
    return {
      ...v,
      prevSpeedKmh: startSpeedKmh,
      effectiveSpeedKmh: startSpeedKmh,
      brakingIntensity: isHardBraking ? 0.92 : v.state === "STOPPED" ? 0.35 : 0,
      trail: [{ position: v.position, lane: v.lane, intensity: isHardBraking ? 0.95 : 0.2, age: 0 }],
      lastTrailSampleSec: 0,
      geohash: getGeohashForPosition(v.position),
    };
  });

  const { geohashSegments, activeGeohash } = deriveSegmentsAndActiveGeohash(
    config,
    vehicles
  );

  return {
    scenario: config.id,
    displayName: config.displayName,
    risk: config.risk,
    visibilityMeters: config.visibilityMeters,
    recommendedSpeedKmh: config.recommendedSpeedKmh,
    fogZones: config.fogZones,
    elapsedSec: 0,
    vehicles,
    selectedVehicleId: vehicles[0]?.id || null,
    falsePositiveSuppressed: scenarioKey === "SINGLE VEHICLE",
    geohashSegments,
    activeGeohash,
  };
}

/**
 * Advances moving vehicles smoothly by one animation step with easeOutCubic
 * fog-entry braking deceleration, same-lane headway separation, and
 * time-normalized braking trails.
 */
export function stepSimulationState(prevState, dtScale) {
  const hasMovingVehicles = prevState.vehicles.some(
    (v) => v.speedPctPerTick !== 0
  );
  if (!hasMovingVehicles) {
    return prevState;
  }

  const dtSec = Math.min(0.05, Math.max(0.004, (dtScale * 16.67) / 1000));
  const nextElapsedSec = (prevState.elapsedSec || 0) + dtSec;
  const config = SCENARIOS[prevState.scenario] || SCENARIOS.NORMAL;
  const minLaneHeadwayPct = 11.5;

  const vehicles = prevState.vehicles.map((vehicle) => {
    if (vehicle.speedPctPerTick === 0) return vehicle;

    const decelProgress =
      typeof vehicle.initialSpeedKmh === "number"
        ? easeOutCubic(nextElapsedSec / BRAKE_DECEL_DURATION_SEC)
        : 1;

    const startTick = vehicle.initialSpeedPctPerTick ?? vehicle.speedPctPerTick;
    const baseStepPerTick =
      startTick + (vehicle.speedPctPerTick - startTick) * decelProgress;

    const startKmh = vehicle.initialSpeedKmh ?? vehicle.speedKmh;
    let effectiveSpeedKmh = Math.round(
      startKmh + (vehicle.speedKmh - startKmh) * decelProgress
    );
    let stepDelta = baseStepPerTick * dtScale;

    // Prevent same-lane overlap by respecting headway to the nearest vehicle ahead
    const sameLaneOthers = prevState.vehicles.filter(
      (other) => other.id !== vehicle.id && other.lane === vehicle.lane
    );

    for (const ahead of sameLaneOthers) {
      const aheadTick =
        ahead.initialSpeedPctPerTick !== undefined
          ? ahead.initialSpeedPctPerTick +
            (ahead.speedPctPerTick - ahead.initialSpeedPctPerTick) *
              easeOutCubic(nextElapsedSec / BRAKE_DECEL_DURATION_SEC)
          : ahead.speedPctPerTick;
      const gap = (ahead.position - vehicle.position + 110) % 110;
      if (gap > 0 && gap < minLaneHeadwayPct) {
        stepDelta = Math.min(stepDelta, aheadTick * dtScale);
        effectiveSpeedKmh = Math.min(
          effectiveSpeedKmh,
          ahead.effectiveSpeedKmh ?? ahead.speedKmh
        );
      }
    }

    const nextPos = vehicle.position + stepDelta;
    const wrapped = nextPos >= 103;
    const wrappedPos = wrapped ? -7 : nextPos;

    const prevSpeed = vehicle.prevSpeedKmh ?? startKmh;
    const speedDrop = startKmh - effectiveSpeedKmh;
    const isHardBraking = speedDrop > 25 || (vehicle.isConvoy && config.risk === "PILEUP_RISK");
    const targetBrake = isHardBraking
      ? Math.max(0.55, Math.min(1, speedDrop / 65))
      : 0;
    const prevBrake = vehicle.brakingIntensity ?? 0;
    const brakingIntensity =
      prevBrake + (targetBrake - prevBrake) * Math.min(1, dtSec * 8);

    const agedTrail = wrapped
      ? []
      : (vehicle.trail || [])
          .map((pt) => ({ ...pt, age: pt.age + dtSec }))
          .filter((pt) => pt.age <= 0.78);

    const shouldSample =
      wrapped ||
      nextElapsedSec - (vehicle.lastTrailSampleSec || 0) >= 0.042;
    const nextTrail = shouldSample
      ? [
          ...agedTrail.slice(-15),
          {
            position: wrappedPos,
            lane: vehicle.lane,
            intensity: brakingIntensity > 0.2 ? brakingIntensity : 0.16,
            age: 0,
          },
        ]
      : agedTrail;

    return {
      ...vehicle,
      position: wrappedPos,
      prevSpeedKmh: prevSpeed,
      effectiveSpeedKmh,
      brakingIntensity,
      trail: nextTrail,
      lastTrailSampleSec: shouldSample
        ? nextElapsedSec
        : vehicle.lastTrailSampleSec || 0,
      geohash: getGeohashForPosition(wrappedPos),
    };
  });

  const liveConfig = {
    ...config,
    risk: prevState.risk ?? config.risk,
    visibilityMeters: prevState.visibilityMeters ?? config.visibilityMeters,
    affectedGeohashes:
      (prevState.risk ?? config.risk) === "CLEAR"
        ? []
        : config.affectedGeohashes,
  };

  const { geohashSegments, activeGeohash } = deriveSegmentsAndActiveGeohash(
    liveConfig,
    vehicles,
    prevState.geohashSegments
  );

  return {
    ...prevState,
    elapsedSec: nextElapsedSec,
    vehicles,
    geohashSegments,
    activeGeohash,
  };
}
