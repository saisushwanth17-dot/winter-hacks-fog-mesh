"use strict";

const {
  HAZARD_EVENT_SCHEMA_VERSION,
  HAZARD_EVENT_TYPE,
  SEVERITY_RANK,
  SUPPORTED_CORRIDORS,
  SUPPORTED_SEVERITIES,
} = require("./config");

const GEOHASH_RE = /^[0-9b-hjkmnp-z]{6}$/;

function buildExpectedEventId({
  corridorId,
  geohash,
  stateVersion,
  resetGeneration,
  newState,
}) {
  return `${corridorId}#${geohash}#v${stateVersion}#g${resetGeneration}#${newState}`;
}

function isEligibleTransition(previousState, newState) {
  if (previousState === newState) return false;
  if (!SUPPORTED_SEVERITIES.includes(newState)) return false;
  return SEVERITY_RANK[newState] > (SEVERITY_RANK[previousState] ?? -1) || previousState === "CLEAR";
}

function computeRemainingTtl(expiresAtMs, nowMs, maxLifetimeSec = 180) {
  const remainingMs = expiresAtMs - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return { expired: true, remainingMs: 0, ttlSeconds: 0 };
  }
  const ttlSeconds = Math.min(maxLifetimeSec, Math.max(0, Math.floor(remainingMs / 1000)));
  return { expired: false, remainingMs, ttlSeconds };
}

function validateHazardEvent(event, options = {}) {
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const maxLifetimeSec =
    typeof options.eventLifetimeSec === "number" ? options.eventLifetimeSec : 180;

  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return { valid: false, reason: "event_not_object" };
  }
  if (event.schemaVersion !== HAZARD_EVENT_SCHEMA_VERSION) {
    return { valid: false, reason: "invalid_schema_version" };
  }
  if (event.eventType !== HAZARD_EVENT_TYPE) {
    return { valid: false, reason: "invalid_event_type" };
  }
  if (event.simulation !== true) {
    return { valid: false, reason: "missing_simulation_flag" };
  }
  if (typeof event.corridorId !== "string" || !SUPPORTED_CORRIDORS.includes(event.corridorId)) {
    return { valid: false, reason: "invalid_corridor_id" };
  }
  if (typeof event.geohash !== "string" || !GEOHASH_RE.test(event.geohash)) {
    return { valid: false, reason: "invalid_geohash" };
  }
  if (!(event.previousState in SEVERITY_RANK) || !(event.newState in SEVERITY_RANK)) {
    return { valid: false, reason: "invalid_state" };
  }
  if (event.previousState === event.newState) {
    return { valid: false, reason: "non_transition_event" };
  }
  if (!isEligibleTransition(event.previousState, event.newState)) {
    return { valid: false, reason: "ineligible_transition" };
  }
  if (
    !Number.isInteger(event.stateVersion) ||
    event.stateVersion < 1 ||
    !Number.isInteger(event.transitionVersion) ||
    event.transitionVersion < 1 ||
    !Number.isInteger(event.resetGeneration) ||
    event.resetGeneration < 0
  ) {
    return { valid: false, reason: "invalid_version_counters" };
  }
  if (
    !Number.isInteger(event.occurredAtMs) ||
    event.occurredAtMs <= 0 ||
    !Number.isInteger(event.expiresAtMs) ||
    event.expiresAtMs !== event.occurredAtMs + maxLifetimeSec * 1000
  ) {
    return { valid: false, reason: "invalid_timestamps" };
  }
  const expectedId = buildExpectedEventId({
    corridorId: event.corridorId,
    geohash: event.geohash,
    stateVersion: event.stateVersion,
    resetGeneration: event.resetGeneration,
    newState: event.newState,
  });
  if (event.eventId !== expectedId) {
    return { valid: false, reason: "invalid_event_id" };
  }
  if (event.notificationEligible !== true) {
    return { valid: false, reason: "notification_not_eligible" };
  }
  if (event.telemetryTrustTier !== "TRUSTED_SIMULATOR") {
    return { valid: false, reason: "untrusted_telemetry_origin" };
  }

  const ttl = computeRemainingTtl(event.expiresAtMs, nowMs, maxLifetimeSec);
  if (ttl.expired) {
    return { valid: false, reason: "event_expired" };
  }

  return { valid: true, reason: null, ttl };
}

module.exports = {
  buildExpectedEventId,
  isEligibleTransition,
  computeRemainingTtl,
  validateHazardEvent,
};
