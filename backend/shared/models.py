"""Pure-Python data models matching Section 4 locked API & Step Functions contracts."""

from __future__ import annotations

import math
import re
from dataclasses import asdict, dataclass, field
from typing import Any, Optional

try:
    from backend.shared.constants import (
        CORRIDOR_ID_PATTERN,
        EVENT_LIFETIME_SEC,
        GEOHASH_PATTERN,
        HAZARD_EVENT_SCHEMA_VERSION,
        HAZARD_EVENT_TYPE,
        MAX_FUTURE_SKEW_MS,
        MAX_SPEED_KMPH,
        MAX_TELEMETRY_AGE_MS,
        NOTIFICATION_ELIGIBLE_STATES,
        RECOMMENDED_SPEED_BY_STATE,
        TRUST_TIER_PUBLIC,
        TRUST_TIER_SIMULATOR,
        VALID_STATES,
        VALID_TRUST_TIERS,
        VEHICLE_ID_PATTERN,
    )
except ImportError:
    from shared.constants import (
        CORRIDOR_ID_PATTERN,
        EVENT_LIFETIME_SEC,
        GEOHASH_PATTERN,
        HAZARD_EVENT_SCHEMA_VERSION,
        HAZARD_EVENT_TYPE,
        MAX_FUTURE_SKEW_MS,
        MAX_SPEED_KMPH,
        MAX_TELEMETRY_AGE_MS,
        NOTIFICATION_ELIGIBLE_STATES,
        RECOMMENDED_SPEED_BY_STATE,
        TRUST_TIER_PUBLIC,
        TRUST_TIER_SIMULATOR,
        VALID_STATES,
        VALID_TRUST_TIERS,
        VEHICLE_ID_PATTERN,
    )

_CORRIDOR_ID_RE = re.compile(CORRIDOR_ID_PATTERN)
_VEHICLE_ID_RE = re.compile(VEHICLE_ID_PATTERN)
_GEOHASH_RE = re.compile(GEOHASH_PATTERN)


def _parse_finite_float(value: Any, field_name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{field_name} must be a finite number.")
    parsed = float(value)
    if not math.isfinite(parsed):
        raise ValueError(f"{field_name} must be finite.")
    return parsed


def _parse_positive_int(value: Any, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{field_name} must be a positive epoch millisecond integer.")
    if value <= 0:
        raise ValueError(f"{field_name} must be a positive epoch millisecond integer.")
    return value


def validate_corridor_id(corridor_id: str) -> str:
    cleaned = str(corridor_id).strip()
    if not _CORRIDOR_ID_RE.match(cleaned):
        raise ValueError(
            "corridorId must be 3-64 lowercase alphanumeric or hyphen characters."
        )
    return cleaned


def validate_telemetry_timestamp(timestamp_ms: int, now_ms: int) -> None:
    if timestamp_ms > now_ms + MAX_FUTURE_SKEW_MS:
        raise ValueError("timestampMs cannot be more than 60 seconds in the future.")
    if timestamp_ms < now_ms - MAX_TELEMETRY_AGE_MS:
        raise ValueError("timestampMs is too old to ingest (> 3600 seconds).")


@dataclass(frozen=True)
class TelemetryRequest:
    vehicleId: str
    corridorId: str
    lat: float
    lon: float
    speedKmph: float
    prevSpeedKmph: float
    visibilityScore: float
    timestampMs: int

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> TelemetryRequest:
        if not isinstance(data, dict):
            raise ValueError("Telemetry payload must be a JSON object.")
        required = (
            "vehicleId",
            "corridorId",
            "lat",
            "lon",
            "speedKmph",
            "prevSpeedKmph",
            "visibilityScore",
            "timestampMs",
        )
        missing = [k for k in required if k not in data]
        if missing:
            raise ValueError(f"Missing required fields: {', '.join(missing)}")

        if not isinstance(data["vehicleId"], str):
            raise ValueError("vehicleId must be a non-empty string.")
        if not isinstance(data["corridorId"], str):
            raise ValueError("corridorId must be a non-empty string.")

        vehicle_id = data["vehicleId"].strip()
        if not vehicle_id or not _VEHICLE_ID_RE.match(vehicle_id):
            raise ValueError(
                "vehicleId must be 1-64 characters matching [A-Za-z0-9._:-]."
            )
        corridor_id = validate_corridor_id(data["corridorId"])

        lat = _parse_finite_float(data["lat"], "lat")
        lon = _parse_finite_float(data["lon"], "lon")
        if not (-90.0 <= lat <= 90.0):
            raise ValueError("lat must be between -90 and 90.")
        if not (-180.0 <= lon <= 180.0):
            raise ValueError("lon must be between -180 and 180.")

        speed = _parse_finite_float(data["speedKmph"], "speedKmph")
        prev_speed = _parse_finite_float(data["prevSpeedKmph"], "prevSpeedKmph")
        if speed < 0.0 or prev_speed < 0.0:
            raise ValueError("speedKmph and prevSpeedKmph must be non-negative.")
        if speed > MAX_SPEED_KMPH or prev_speed > MAX_SPEED_KMPH:
            raise ValueError(
                f"speedKmph and prevSpeedKmph must not exceed {MAX_SPEED_KMPH}."
            )

        visibility = _parse_finite_float(data["visibilityScore"], "visibilityScore")
        if not (0.0 <= visibility <= 1.0):
            raise ValueError("visibilityScore must be between 0.0 and 1.0.")

        timestamp_ms = _parse_positive_int(data["timestampMs"], "timestampMs")

        return cls(
            vehicleId=vehicle_id,
            corridorId=corridor_id,
            lat=lat,
            lon=lon,
            speedKmph=speed,
            prevSpeedKmph=prev_speed,
            visibilityScore=visibility,
            timestampMs=timestamp_ms,
        )

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class TelemetryResponse:
    accepted: bool
    geohash: str
    corridorId: str
    segmentState: str
    previousState: str
    stateChanged: bool
    consensusScore: float
    activeVehiclesInSegment: int
    falsePositiveSuppressed: bool
    suppressionReason: Optional[str]
    recommendedSpeedKmph: int
    stepFunctionExecutionArn: Optional[str]
    processingLatencyMs: int
    stateVersion: int = 1
    transitionVersion: int = 0
    resetGeneration: int = 0
    eventId: Optional[str] = None
    notificationEligible: bool = False
    workflowDispatchError: Optional[str] = None
    telemetryTrustTier: str = TRUST_TIER_PUBLIC

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class GeoPoint:
    lat: float
    lon: float

    def to_dict(self) -> dict[str, float]:
        return {"lat": self.lat, "lon": self.lon}


@dataclass(frozen=True)
class CorridorSegment:
    geohash: str
    kmMarker: float
    center: GeoPoint
    state: str
    consensusScore: float
    activeVehicleCount: int
    avgSpeedKmph: float
    recommendedSpeedKmph: int
    lastUpdatedMs: int
    lastExecutionArn: Optional[str] = None
    stateVersion: int = 1
    transitionVersion: int = 0
    resetGeneration: int = 0
    lastEventId: Optional[str] = None
    trustedOrigin: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "geohash": self.geohash,
            "kmMarker": self.kmMarker,
            "center": self.center.to_dict(),
            "state": self.state,
            "consensusScore": self.consensusScore,
            "activeVehicleCount": self.activeVehicleCount,
            "avgSpeedKmph": self.avgSpeedKmph,
            "recommendedSpeedKmph": self.recommendedSpeedKmph,
            "lastUpdatedMs": self.lastUpdatedMs,
            "lastExecutionArn": self.lastExecutionArn,
            "stateVersion": self.stateVersion,
            "transitionVersion": self.transitionVersion,
            "resetGeneration": self.resetGeneration,
            "lastEventId": self.lastEventId,
            "trustedOrigin": self.trustedOrigin,
        }


@dataclass(frozen=True)
class CorridorStateResponse:
    corridorId: str
    corridorName: str
    generatedAtMs: int
    overallStatus: str
    segments: list[CorridorSegment] = field(default_factory=list)
    resetGeneration: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "corridorId": self.corridorId,
            "corridorName": self.corridorName,
            "generatedAtMs": self.generatedAtMs,
            "overallStatus": self.overallStatus,
            "resetGeneration": self.resetGeneration,
            "segments": [seg.to_dict() for seg in self.segments],
        }


@dataclass(frozen=True)
class VoiceAlertRequest:
    corridorId: str
    geohash: str
    state: str
    language: str
    distanceMeters: int
    recommendedSpeedKmph: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class VoiceAlertResponse:
    language: str
    voiceId: str
    alertText: str
    audioBase64: str
    mimeType: str
    cached: bool
    latencyMs: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class StepFunctionPayload:
    corridorId: str
    geohash: str
    previousState: str
    newState: str
    consensusScore: float
    activeVehicles: int
    recommendedSpeedKmph: int
    timestampMs: int
    schemaVersion: str = HAZARD_EVENT_SCHEMA_VERSION
    eventId: Optional[str] = None
    eventType: str = HAZARD_EVENT_TYPE
    kmMarker: float = 0.0
    stateVersion: int = 1
    transitionVersion: int = 1
    resetGeneration: int = 0
    occurredAtMs: Optional[int] = None
    expiresAtMs: Optional[int] = None
    simulation: bool = True
    notificationEligible: bool = False
    telemetryTrustTier: str = TRUST_TIER_PUBLIC

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class HazardEvent:
    schemaVersion: str
    eventId: str
    eventType: str
    corridorId: str
    geohash: str
    kmMarker: float
    previousState: str
    newState: str
    consensusScore: float
    activeVehicles: int
    recommendedSpeedKmph: int
    stateVersion: int
    transitionVersion: int
    resetGeneration: int
    occurredAtMs: int
    expiresAtMs: int
    simulation: bool
    notificationEligible: bool
    timestampMs: int
    telemetryTrustTier: str = TRUST_TIER_PUBLIC

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    def to_step_function_payload(self) -> StepFunctionPayload:
        return StepFunctionPayload(
            corridorId=self.corridorId,
            geohash=self.geohash,
            previousState=self.previousState,
            newState=self.newState,
            consensusScore=self.consensusScore,
            activeVehicles=self.activeVehicles,
            recommendedSpeedKmph=self.recommendedSpeedKmph,
            timestampMs=self.timestampMs,
            schemaVersion=self.schemaVersion,
            eventId=self.eventId,
            eventType=self.eventType,
            kmMarker=self.kmMarker,
            stateVersion=self.stateVersion,
            transitionVersion=self.transitionVersion,
            resetGeneration=self.resetGeneration,
            occurredAtMs=self.occurredAtMs,
            expiresAtMs=self.expiresAtMs,
            simulation=self.simulation,
            notificationEligible=self.notificationEligible,
            telemetryTrustTier=self.telemetryTrustTier,
        )


def is_notification_eligible_transition(
    previous_state: str, new_state: str
) -> bool:
    """Return True only for escalations/advisories entering PATCHY_FOG or PILEUP_RISK."""
    return previous_state != new_state and new_state in NOTIFICATION_ELIGIBLE_STATES


def build_deterministic_event_id(
    corridor_id: str,
    geohash: str,
    state_version: int,
    reset_generation: int,
    new_state: str,
) -> str:
    return f"{corridor_id}#{geohash}#v{state_version}#g{reset_generation}#{new_state}"


def build_hazard_event(
    *,
    corridor_id: str,
    geohash: str,
    km_marker: float,
    previous_state: str,
    new_state: str,
    consensus_score: float,
    active_vehicles: int,
    recommended_speed_kmph: int,
    state_version: int,
    transition_version: int,
    reset_generation: int,
    occurred_at_ms: int,
    notification_eligible: bool,
    telemetry_trust_tier: str = TRUST_TIER_PUBLIC,
) -> HazardEvent:
    event_id = build_deterministic_event_id(
        corridor_id=corridor_id,
        geohash=geohash,
        state_version=state_version,
        reset_generation=reset_generation,
        new_state=new_state,
    )
    expires_at_ms = occurred_at_ms + EVENT_LIFETIME_SEC * 1000
    return HazardEvent(
        schemaVersion=HAZARD_EVENT_SCHEMA_VERSION,
        eventId=event_id,
        eventType=HAZARD_EVENT_TYPE,
        corridorId=corridor_id,
        geohash=geohash,
        kmMarker=round(float(km_marker), 1),
        previousState=previous_state,
        newState=new_state,
        consensusScore=round(float(consensus_score), 4),
        activeVehicles=int(active_vehicles),
        recommendedSpeedKmph=int(recommended_speed_kmph),
        stateVersion=int(state_version),
        transitionVersion=int(transition_version),
        resetGeneration=int(reset_generation),
        occurredAtMs=int(occurred_at_ms),
        expiresAtMs=int(expires_at_ms),
        simulation=True,
        notificationEligible=bool(notification_eligible),
        timestampMs=int(occurred_at_ms),
        telemetryTrustTier=telemetry_trust_tier,
    )


def validate_hazard_event(
    event: HazardEvent | dict[str, Any], now_ms: Optional[int] = None
) -> tuple[bool, Optional[str]]:
    data = event.to_dict() if isinstance(event, HazardEvent) else event
    if not isinstance(data, dict):
        return False, "event_not_dict"

    if data.get("schemaVersion") != HAZARD_EVENT_SCHEMA_VERSION:
        return False, "invalid_schema_version"
    if data.get("eventType") != HAZARD_EVENT_TYPE:
        return False, "invalid_event_type"
    if data.get("simulation") is not True:
        return False, "missing_simulation_flag"

    corridor_id = data.get("corridorId")
    if not isinstance(corridor_id, str) or not _CORRIDOR_ID_RE.match(corridor_id):
        return False, "invalid_corridor_id"

    geohash = data.get("geohash")
    if not isinstance(geohash, str) or not _GEOHASH_RE.match(geohash):
        return False, "invalid_geohash"

    prev_state = data.get("previousState")
    new_state = data.get("newState")
    if prev_state not in VALID_STATES or new_state not in VALID_STATES:
        return False, "invalid_state"
    if prev_state == new_state:
        return False, "non_transition_event"

    km_marker = data.get("kmMarker")
    if (
        isinstance(km_marker, bool)
        or not isinstance(km_marker, (int, float))
        or not math.isfinite(float(km_marker))
        or float(km_marker) < 0.0
    ):
        return False, "invalid_km_marker"

    score = data.get("consensusScore")
    if (
        isinstance(score, bool)
        or not isinstance(score, (int, float))
        or not math.isfinite(float(score))
        or not (0.0 <= float(score) <= 1.0)
    ):
        return False, "invalid_consensus_score"

    active_vehicles = data.get("activeVehicles")
    if (
        isinstance(active_vehicles, bool)
        or not isinstance(active_vehicles, int)
        or active_vehicles < 0
    ):
        return False, "invalid_active_vehicles"

    rec_speed = data.get("recommendedSpeedKmph")
    if rec_speed != RECOMMENDED_SPEED_BY_STATE.get(new_state):
        return False, "invalid_recommended_speed"

    state_ver = data.get("stateVersion")
    trans_ver = data.get("transitionVersion")
    reset_gen = data.get("resetGeneration")
    if isinstance(state_ver, bool) or not isinstance(state_ver, int) or state_ver < 1:
        return False, "invalid_state_version"
    if isinstance(trans_ver, bool) or not isinstance(trans_ver, int) or trans_ver < 1:
        return False, "invalid_transition_version"
    if isinstance(reset_gen, bool) or not isinstance(reset_gen, int) or reset_gen < 0:
        return False, "invalid_reset_generation"

    occurred_ms = data.get("occurredAtMs")
    expires_ms = data.get("expiresAtMs")
    if isinstance(occurred_ms, bool) or not isinstance(occurred_ms, int) or occurred_ms <= 0:
        return False, "invalid_occurred_at"
    if (
        isinstance(expires_ms, bool)
        or not isinstance(expires_ms, int)
        or expires_ms != occurred_ms + EVENT_LIFETIME_SEC * 1000
    ):
        return False, "invalid_expires_at"

    expected_id = build_deterministic_event_id(
        corridor_id=corridor_id,
        geohash=geohash,
        state_version=state_ver,
        reset_generation=reset_gen,
        new_state=new_state,
    )
    if data.get("eventId") != expected_id:
        return False, "invalid_event_id"

    if not isinstance(data.get("notificationEligible"), bool):
        return False, "invalid_notification_eligible"

    trust_tier = data.get("telemetryTrustTier", TRUST_TIER_PUBLIC)
    if trust_tier not in VALID_TRUST_TIERS:
        return False, "invalid_trust_tier"
    if data.get("notificationEligible") is True and trust_tier != TRUST_TIER_SIMULATOR:
        return False, "untrusted_notification_eligible"

    if now_ms is not None and now_ms > expires_ms:
        return False, "event_expired"

    return True, None


@dataclass(frozen=True)
class ResetCorridorResponse:
    reset: bool
    corridorId: str
    deletedTelemetryCount: int
    deletedSegmentCount: int
    resetGeneration: int = 0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
