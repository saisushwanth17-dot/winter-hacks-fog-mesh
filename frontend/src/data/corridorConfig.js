/**
 * Shared ZeroVis Corridor Configuration (Non-Simulated)
 * ---------------------------------------------------------------------------
 * Defines visual risk palette tokens and default corridor GeoHash layout
 * used to render live telemetry returned by GET /corridor/{corridorId}/state.
 */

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

export function getGeohashForPosition(positionPct) {
  const clamped = Math.max(0, Math.min(99.9, positionPct));
  const index = Math.min(
    CORRIDOR_GEOHASH_SEGMENTS.length - 1,
    Math.floor((clamped / 100) * CORRIDOR_GEOHASH_SEGMENTS.length)
  );
  return CORRIDOR_GEOHASH_SEGMENTS[index].id;
}
