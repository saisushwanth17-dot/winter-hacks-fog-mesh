/**
 * Frontend Demo Scenario & Corridor Definitions
 * ---------------------------------------------------------------------------
 * IMPORTANT: All telemetry, GeoHash visibility, and vehicle coordinates in
 * this file are simulated frontend demo data for Member 4 visualization.
 * They are NOT live road sensor readings or AWS backend outputs.
 */

export const DATA_PROVENANCE = {
  mode: "CORRIDOR_SIMULATION",
  label: "SIMULATION MODE",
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
  { id: "ttnf8u", kmRange: "KM 42.0–42.5", label: "Sector A", startPct: 0, endPct: 25 },
  { id: "ttnf8v", kmRange: "KM 42.5–43.0", label: "Sector B", startPct: 25, endPct: 50 },
  { id: "ttnf8y", kmRange: "KM 43.0–43.5", label: "Sector C", startPct: 50, endPct: 75 },
  { id: "ttnf8z", kmRange: "KM 43.5–44.0", label: "Sector D", startPct: 75, endPct: 100 },
];

export const SCENARIOS = {
  NORMAL: {
    id: "NORMAL",
    displayName: "CORRIDOR NOMINAL",
    shortLabel: "RESET CORRIDOR",
    risk: "CLEAR",
    visibilityMeters: 500,
    recommendedSpeedKmh: 80,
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
    recommendedSpeedKmh: 80,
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
    recommendedSpeedKmh: 20,
    fogZones: [{ startPct: 25, widthPct: 50, intensity: "black" }],
    affectedGeohashes: ["ttnf8v", "ttnf8y"],
    vehicles: [
      {
        id: "V-301",
        tag: "LEAD TRUCK",
        lane: 2,
        position: 62,
        speedPctPerTick: 0.055,
        speedKmh: 18,
        state: "MOVING",
        isConvoy: true,
      },
      {
        id: "V-302",
        tag: "CONVOY SUV",
        lane: 2,
        position: 45,
        speedPctPerTick: 0.062,
        speedKmh: 20,
        state: "MOVING",
        isConvoy: true,
      },
      {
        id: "V-303",
        tag: "CONVOY SEDAN",
        lane: 1,
        position: 38,
        speedPctPerTick: 0.074,
        speedKmh: 24,
        state: "MOVING",
        isConvoy: true,
      },
      {
        id: "V-304",
        tag: "COACH BUS",
        lane: 3,
        position: 29,
        speedPctPerTick: 0.046,
        speedKmh: 15,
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

function deriveSegmentsAndActiveGeohash(scenarioConfig, vehicles) {
  const baseAffected = new Set(scenarioConfig.affectedGeohashes || []);

  const geohashSegments = CORRIDOR_GEOHASH_SEGMENTS.map((segment) => {
    const vehiclesInCell = vehicles.filter((v) => v.geohash === segment.id);
    const hasHazardNode = vehiclesInCell.some(
      (v) => v.state === "STOPPED" || v.isConvoy
    );

    const isAffected =
      scenarioConfig.risk !== "CLEAR" &&
      (baseAffected.has(segment.id) || hasHazardNode);

    const segRisk = isAffected ? scenarioConfig.risk : "CLEAR";
    const segVisibility = isAffected ? scenarioConfig.visibilityMeters : 500;

    return {
      ...segment,
      risk: segRisk,
      visibilityMeters: segVisibility,
      vehicleCount: vehiclesInCell.length,
      isAffected,
      isHighlighted: scenarioConfig.risk === "CLEAR" || isAffected,
    };
  });

  const priorityVehicle =
    vehicles.find((v) => v.state === "STOPPED") ||
    vehicles.find((v) => v.isConvoy) ||
    vehicles[0];

  const activeGeohash =
    scenarioConfig.affectedGeohashes[0] ||
    priorityVehicle?.geohash ||
    CORRIDOR_GEOHASH_SEGMENTS[0].id;

  return { geohashSegments, activeGeohash };
}

/**
 * Creates a complete, synchronized React simulation state for a scenario.
 */
export function createSimulationState(scenarioKey = "NORMAL") {
  const config = SCENARIOS[scenarioKey] || SCENARIOS.NORMAL;
  const vehicles = config.vehicles.map((v) => ({
    ...v,
    effectiveSpeedKmh: v.speedKmh,
    geohash: getGeohashForPosition(v.position),
  }));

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
    vehicles,
    selectedVehicleId: vehicles[0]?.id || null,
    falsePositiveSuppressed: scenarioKey === "SINGLE VEHICLE",
    geohashSegments,
    activeGeohash,
  };
}

/**
 * Advances moving vehicles smoothly by one animation step with simple
 * same-lane headway separation, keeping GeoHash segment counts and
 * visibility/risk highlights synchronized within the same state object.
 */
export function stepSimulationState(prevState, dtScale) {
  const hasMovingVehicles = prevState.vehicles.some(
    (v) => v.speedPctPerTick !== 0
  );
  if (!hasMovingVehicles) {
    return prevState;
  }

  const config = SCENARIOS[prevState.scenario] || SCENARIOS.NORMAL;
  const minLaneHeadwayPct = 13;

  const vehicles = prevState.vehicles.map((vehicle) => {
    if (vehicle.speedPctPerTick === 0) return vehicle;

    let stepDelta = vehicle.speedPctPerTick * dtScale;
    let effectiveSpeedKmh = vehicle.speedKmh;

    // Prevent same-lane overlap by respecting headway to the nearest vehicle ahead
    const sameLaneOthers = prevState.vehicles.filter(
      (other) => other.id !== vehicle.id && other.lane === vehicle.lane
    );

    for (const ahead of sameLaneOthers) {
      const gap = (ahead.position - vehicle.position + 110) % 110;
      if (gap > 0 && gap < minLaneHeadwayPct) {
        stepDelta = Math.min(stepDelta, ahead.speedPctPerTick * dtScale);
        effectiveSpeedKmh = Math.min(effectiveSpeedKmh, ahead.speedKmh);
      }
    }

    const nextPos = vehicle.position + stepDelta;
    const wrappedPos = nextPos >= 103 ? -7 : nextPos;

    return {
      ...vehicle,
      position: wrappedPos,
      effectiveSpeedKmh,
      geohash: getGeohashForPosition(wrappedPos),
    };
  });

  const { geohashSegments, activeGeohash } = deriveSegmentsAndActiveGeohash(
    config,
    vehicles
  );

  return {
    ...prevState,
    vehicles,
    geohashSegments,
    activeGeohash,
  };
}
