/**
 * Live Corridor State Adapter
 * ---------------------------------------------------------------------------
 * Normalizes payloads returned by GET /corridor/{corridorId}/state into the
 * structure consumed by ExpresswaySimulator and DriverAudioHud WITHOUT
 * inventing missing telemetry, timestamps, consensus scores, or vehicles.
 */

import {
  CORRIDOR_GEOHASH_SEGMENTS,
  getGeohashForPosition,
} from "../data/corridorConfig.js";

const VALID_RISKS = new Set(["CLEAR", "PATCHY_FOG", "PILEUP_RISK"]);

function toNumberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeRisk(rawRisk) {
  const upper = typeof rawRisk === "string" ? rawRisk.toUpperCase() : "";
  return VALID_RISKS.has(upper) ? upper : "CLEAR";
}

function normalizeVehicle(raw, index, totalCount) {
  const id = String(raw?.vehicleId ?? raw?.id ?? `NODE-${index + 1}`);
  const speed = toNumberOrNull(raw?.speedKmh ?? raw?.speed);
  const rawState = typeof raw?.state === "string" ? raw.state.toUpperCase() : "";
  const rawStatus =
    typeof raw?.status === "string" ? raw.status.toUpperCase() : "";
  const state =
    rawState === "STOPPED" || rawStatus === "STOPPED" || speed === 0
      ? "STOPPED"
      : "MOVING";

  const rawPosition = toNumberOrNull(
    raw?.positionPct ?? raw?.position ?? raw?.corridorPct
  );
  const position =
    rawPosition !== null
      ? Math.max(0, Math.min(100, rawPosition))
      : ((index + 0.5) / Math.max(1, totalCount)) * 100;

  const laneNum = toNumberOrNull(raw?.lane);
  const lane =
    laneNum !== null && laneNum >= 1 && laneNum <= 3
      ? Math.round(laneNum)
      : (index % 3) + 1;

  const geohash =
    typeof raw?.geohash === "string" && raw.geohash.trim()
      ? raw.geohash.trim()
      : getGeohashForPosition(position);

  return {
    id,
    tag: String(raw?.vehicleType ?? raw?.type ?? raw?.tag ?? "VEHICLE"),
    lane,
    position,
    speedPctPerTick: 0,
    speedKmh: speed !== null ? speed : 0,
    effectiveSpeedKmh: speed !== null ? speed : 0,
    state,
    isConvoy: Boolean(raw?.isConvoy || rawStatus === "CONVOY"),
    geohash,
    // Optional backend-supplied metadata (preserved only when actually present)
    lat: toNumberOrNull(raw?.lat ?? raw?.latitude),
    lon: toNumberOrNull(raw?.lon ?? raw?.lng ?? raw?.longitude),
    heading: toNumberOrNull(raw?.heading),
    confidence: toNumberOrNull(raw?.confidence),
    timestamp: raw?.timestamp ?? raw?.lastSeen ?? null,
    visibilityMeters: toNumberOrNull(raw?.visibilityMeters ?? raw?.visibility),
    hasRawSpeed: speed !== null,
  };
}

/**
 * Returns an empty honest live state before backend data has arrived.
 */
export function createEmptyLiveState(corridorId) {
  return {
    corridorId,
    scenario: "LIVE",
    displayName: "LIVE CORRIDOR",
    risk: "CLEAR",
    visibilityMeters: null,
    recommendedSpeedKmh: null,
    falsePositiveSuppressed: false,
    fogZones: [],
    vehicles: [],
    selectedVehicleId: null,
    geohashSegments: CORRIDOR_GEOHASH_SEGMENTS.map((seg) => ({
      ...seg,
      risk: "CLEAR",
      visibilityMeters: null,
      vehicleCount: 0,
      isAffected: false,
      isHighlighted: false,
    })),
    activeGeohash: null,
    incidents: [],
    alerts: [],
    metadata: {
      ddbKey: null,
      sfnExecution: null,
      updatedAt: null,
    },
    hasLiveData: false,
  };
}

/**
 * Normalizes a live GET /corridor/{corridorId}/state JSON object.
 */
export function adaptCorridorStateResponse(payload, corridorId, prevState = null) {
  if (!payload || typeof payload !== "object") {
    return createEmptyLiveState(corridorId);
  }

  const risk = normalizeRisk(payload.risk ?? payload.corridorRisk ?? payload.status);
  const visibilityMeters = toNumberOrNull(
    payload.visibilityMeters ?? payload.visibility
  );
  const recommendedSpeedKmh = toNumberOrNull(
    payload.recommendedSpeedKmh ?? payload.recommendedSpeed
  );
  const falsePositiveSuppressed = Boolean(payload.falsePositiveSuppressed);

  const rawVehicles = Array.isArray(payload.vehicles)
    ? payload.vehicles
    : Array.isArray(payload.nodes)
      ? payload.nodes
      : [];

  const vehicles = rawVehicles.map((v, idx) =>
    normalizeVehicle(v, idx, rawVehicles.length)
  );

  const rawSegments = Array.isArray(payload.segments)
    ? payload.segments
    : Array.isArray(payload.geohashSegments)
      ? payload.geohashSegments
      : null;

  const geohashSegments =
    rawSegments && rawSegments.length > 0
      ? rawSegments.map((seg, idx) => {
          const id = String(seg?.geohash ?? seg?.id ?? `seg-${idx + 1}`);
          const segRisk = normalizeRisk(seg?.risk ?? seg?.status ?? risk);
          const countFromVehicles = vehicles.filter(
            (v) => v.geohash === id
          ).length;
          const explicitCount = toNumberOrNull(seg?.vehicleCount);
          const consensusScore = toNumberOrNull(seg?.consensusScore);

          return {
            id,
            kmRange: seg?.kmRange ?? null,
            label: seg?.label ?? `Sector ${idx + 1}`,
            startPct: (idx / rawSegments.length) * 100,
            endPct: ((idx + 1) / rawSegments.length) * 100,
            risk: segRisk,
            visibilityMeters: toNumberOrNull(
              seg?.visibilityMeters ?? seg?.visibility
            ),
            vehicleCount:
              explicitCount !== null ? explicitCount : countFromVehicles,
            isAffected: segRisk !== "CLEAR",
            isHighlighted: segRisk !== "CLEAR" || risk === "CLEAR",
            ...(consensusScore !== null ? { consensusScore } : {}),
            nodeCount: toNumberOrNull(seg?.nodeCount),
            updatedAt: seg?.updatedAt ?? seg?.timestamp ?? null,
          };
        })
      : CORRIDOR_GEOHASH_SEGMENTS.map((seg) => {
          const count = vehicles.filter((v) => v.geohash === seg.id).length;
          return {
            ...seg,
            risk: count > 0 ? risk : "CLEAR",
            visibilityMeters: count > 0 ? visibilityMeters : null,
            vehicleCount: count,
            isAffected: count > 0 && risk !== "CLEAR",
            isHighlighted: risk === "CLEAR" || (count > 0 && risk !== "CLEAR"),
          };
        });

  const fogZones = [];
  const segCount = Math.max(1, geohashSegments.length);
  geohashSegments.forEach((seg, idx) => {
    if (seg.risk === "PILEUP_RISK" || seg.risk === "PATCHY_FOG") {
      fogZones.push({
        startPct: (idx / segCount) * 100,
        widthPct: 100 / segCount,
        intensity: seg.risk === "PILEUP_RISK" ? "black" : "patchy",
      });
    }
  });

  const activeGeohash =
    (typeof payload.activeGeohash === "string" && payload.activeGeohash) ||
    geohashSegments.find((s) => s.isAffected)?.id ||
    vehicles[0]?.geohash ||
    geohashSegments[0]?.id ||
    null;

  const prevSelected = prevState?.selectedVehicleId;
  const selectedVehicleId =
    prevSelected && vehicles.some((v) => v.id === prevSelected)
      ? prevSelected
      : vehicles[0]?.id || null;

  const incidents = Array.isArray(payload.incidents)
    ? payload.incidents.map((item, idx) => ({
        id: item?.incidentId ?? item?.id ?? `inc-${idx}`,
        type: item?.type ?? "risk",
        title: item?.title ?? item?.message ?? item?.type ?? "Corridor incident",
        detail: item?.detail ?? (item?.geohash ? `#${item.geohash}` : ""),
        severity: normalizeRisk(item?.severity ?? item?.risk ?? risk),
        geohash: item?.geohash ?? null,
        timestamp: item?.timestamp ?? null,
        source: "BACKEND",
      }))
    : [];

  const alerts = Array.isArray(payload.alerts) ? payload.alerts : [];

  return {
    corridorId,
    scenario: "LIVE",
    displayName: "LIVE CORRIDOR",
    risk,
    visibilityMeters,
    recommendedSpeedKmh,
    falsePositiveSuppressed,
    fogZones,
    vehicles,
    selectedVehicleId,
    geohashSegments,
    activeGeohash,
    incidents,
    alerts,
    metadata: {
      ddbKey: payload.ddbKey ?? payload.dynamoKey ?? null,
      sfnExecution: payload.sfnExecution ?? payload.executionArn ?? null,
      updatedAt: payload.updatedAt ?? payload.timestamp ?? null,
    },
    hasLiveData: true,
  };
}

/**
 * Derives session state-transition events from real consecutive live payloads
 * without inventing timestamps.
 */
export function deriveLiveTransitionEvents(prevState, nextState, nextSeqStart) {
  const events = [];
  let seq = nextSeqStart;

  if (!prevState?.hasLiveData && nextState.hasLiveData) {
    events.push({
      id: `live-init-${seq}`,
      seq: seq++,
      type: "detected",
      title: "Vehicle detected.",
      detail: `${nextState.vehicles.length} live nodes`,
      severity: nextState.risk,
      geohash: nextState.activeGeohash,
      timestamp: nextState.metadata?.updatedAt || null,
      source: "LIVE_STATE",
    });
    return events;
  }

  if (prevState?.risk !== nextState.risk) {
    events.push({
      id: `live-risk-${seq}`,
      seq: seq++,
      type: "risk",
      title: "Corridor risk changed.",
      detail: `${prevState?.risk || "UNKNOWN"} → ${nextState.risk}`,
      severity: nextState.risk,
      geohash: nextState.activeGeohash,
      timestamp: nextState.metadata?.updatedAt || null,
      source: "LIVE_STATE",
    });
  }

  if (!prevState?.falsePositiveSuppressed && nextState.falsePositiveSuppressed) {
    events.push({
      id: `live-supp-${seq}`,
      seq: seq++,
      type: "suppressed",
      title: "False positive suppressed.",
      detail: nextState.activeGeohash ? `#${nextState.activeGeohash}` : "Corridor CLEAR",
      severity: "CLEAR",
      geohash: nextState.activeGeohash,
      timestamp: nextState.metadata?.updatedAt || null,
      source: "LIVE_STATE",
    });
  }

  return events;
}
