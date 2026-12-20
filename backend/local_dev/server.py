"""In-memory FastAPI local dev server implementing all 4 locked endpoints on port 8000."""

from __future__ import annotations

import hmac
import math
import os
import threading
import time
import uuid
from typing import Any, Literal, Optional

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from backend.consensus.decay import evaluate_segment_consensus
from backend.consensus.geohash import decode_center, encode, estimate_km_marker
from backend.consensus.handler import _get_allowed_reset_corridors
from backend.consensus.satellite import fetch_satellite_fog_weather
from backend.shared.constants import (
    CORRIDOR_NAMES,
    MAX_SPEED_KMPH,
    NOTIFICATION_ELIGIBLE_STATES,
    STATE_CLEAR,
    STATE_SEVERITY_RANK,
    TRUST_TIER_PUBLIC,
    TRUST_TIER_SIMULATOR,
)
from backend.shared.models import (
    CorridorSegment,
    CorridorStateResponse,
    GeoPoint,
    ResetCorridorResponse,
    TelemetryResponse,
    build_hazard_event,
    is_notification_eligible_transition,
    validate_corridor_id,
    validate_hazard_event,
    validate_telemetry_timestamp,
)
from backend.voice.polly_service import (
    classify_polly_error,
    get_polly_runtime_status,
    synthesize_voice_alert,
)


def _resolve_local_polly_status(verify_auth: bool = False) -> dict[str, Any]:
    """Inspect real AWS authentication & MOCK_POLLY state without mutating os.environ."""
    return get_polly_runtime_status(verify_auth=verify_auth)


class TelemetryBody(BaseModel):
    vehicleId: str = Field(..., min_length=1, max_length=64)
    corridorId: str = Field(..., min_length=3, max_length=64)
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    speedKmph: float = Field(..., ge=0.0, le=MAX_SPEED_KMPH)
    prevSpeedKmph: float = Field(..., ge=0.0, le=MAX_SPEED_KMPH)
    visibilityScore: float = Field(..., ge=0.0, le=1.0)
    timestampMs: int = Field(..., gt=0)

    @field_validator("lat", "lon", "speedKmph", "prevSpeedKmph", "visibilityScore")
    @classmethod
    def _must_be_finite(cls, v: float) -> float:
        if not math.isfinite(v):
            raise ValueError("Value must be finite.")
        return v

    @field_validator("corridorId")
    @classmethod
    def _valid_corridor(cls, v: str) -> str:
        return validate_corridor_id(v)


class VoiceAlertBody(BaseModel):
    corridorId: str = Field(..., min_length=1)
    geohash: str = Field(..., min_length=1)
    state: Literal["CLEAR", "PATCHY_FOG", "PILEUP_RISK"]
    language: Literal["hi-IN", "en-IN"] = "hi-IN"
    distanceMeters: float = Field(default=400, ge=0)
    recommendedSpeedKmph: float = Field(default=25, gt=0, le=250)
    locationName: Optional[str] = None
    timeOfDay: Optional[str] = None
    text: Optional[str] = Field(default=None, max_length=480)


class InMemoryStore:
    """Thread-safe in-memory store mirroring DynamoDB tables & lifecycle generations."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.telemetry: dict[str, list[dict[str, Any]]] = {}
        self.segments: dict[str, dict[str, dict[str, Any]]] = {}
        self.reset_generations: dict[str, int] = {}
        self.reset_in_progress: dict[str, bool] = {}

    def reset(self, corridor_id: str) -> tuple[int, int, int]:
        with self.lock:
            new_gen = self.reset_generations.get(corridor_id, 0) + 1
            self.reset_generations[corridor_id] = new_gen
            self.reset_in_progress[corridor_id] = True
            try:
                prefix = f"CORRIDOR#{corridor_id}#GH#"
                tel_keys = [k for k in self.telemetry if k.startswith(prefix)]
                deleted_tel = sum(len(self.telemetry.pop(k)) for k in tel_keys)
                seg_map = self.segments.pop(corridor_id, {})
                return deleted_tel, len(seg_map), new_gen
            finally:
                self.reset_in_progress[corridor_id] = False


store = InMemoryStore()

app = FastAPI(
    title="ZeroVis — Local Dev Server",
    version="1.1.0",
    description="In-memory consensus + mock Polly voice server for local frontend dev.",
)

_allowed_origins = ["http://localhost:5173", "http://127.0.0.1:5173"]
_extra_origin = os.environ.get("ALLOWED_CORS_ORIGIN", "").strip()
if _extra_origin and _extra_origin not in _allowed_origins:
    _allowed_origins.append(_extra_origin)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=[
        "Content-Type",
        "Authorization",
        "X-Reset-Token",
        "X-Telemetry-Ingest-Token",
    ],
    expose_headers=[
        "X-ZeroVis-Polly-Mode",
        "X-ZeroVis-Polly-Reason",
    ],
)


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}


def _is_ingest_trusted(request: Request) -> bool:
    expected = os.environ.get("TELEMETRY_INGEST_TOKEN", "").strip()
    if not expected:
        return False
    provided = request.headers.get("x-telemetry-ingest-token", "").strip()
    return bool(provided) and hmac.compare_digest(
        provided.encode("utf-8"), expected.encode("utf-8")
    )


def _is_notifications_enabled_local() -> bool:
    return os.environ.get("NOTIFICATIONS_ENABLED", "false").strip().lower() == "true"


def _authorize_local_reset(request: Request) -> None:
    expected = os.environ.get("RESET_AUTH_TOKEN", "").strip()
    provided = request.headers.get("x-reset-token", "").strip()
    if not provided:
        auth_val = request.headers.get("authorization", "").strip()
        if auth_val.lower().startswith("bearer "):
            provided = auth_val[7:].strip()

    if not expected:
        if os.environ.get("LOCAL_DEV_MOCK_AUTH", "false").strip().lower() == "true":
            return
        raise HTTPException(
            status_code=403,
            detail="Reset endpoint is disabled until RESET_AUTH_TOKEN is configured.",
        )

    if not provided:
        raise HTTPException(
            status_code=401,
            detail="Unauthorized: missing reset authorization token.",
        )
    if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(
            status_code=403,
            detail="Forbidden: invalid reset authorization token.",
        )


@app.post("/telemetry")
def post_telemetry(payload: TelemetryBody, request: Request) -> dict[str, Any]:
    start_ns = time.perf_counter_ns()
    now_ms = int(time.time() * 1000)
    try:
        validate_telemetry_timestamp(payload.timestampMs, now_ms)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    geohash = encode(payload.lat, payload.lon)
    center = decode_center(geohash)
    km_marker = estimate_km_marker(center["lat"], center["lon"], payload.corridorId)
    pk_tel = f"CORRIDOR#{payload.corridorId}#GH#{geohash}"

    with store.lock:
        current_gen = store.reset_generations.get(payload.corridorId, 0)
        if store.reset_in_progress.get(payload.corridorId, False):
            latency_ms = max(1, int((time.perf_counter_ns() - start_ns) // 1_000_000))
            return TelemetryResponse(
                accepted=False,
                geohash=geohash,
                corridorId=payload.corridorId,
                segmentState=STATE_CLEAR,
                previousState=STATE_CLEAR,
                stateChanged=False,
                consensusScore=0.0,
                activeVehiclesInSegment=0,
                falsePositiveSuppressed=False,
                suppressionReason="Corridor reset in progress",
                recommendedSpeedKmph=90,
                stepFunctionExecutionArn=None,
                processingLatencyMs=latency_ms,
                stateVersion=0,
                transitionVersion=0,
                resetGeneration=current_gen,
                eventId=None,
                notificationEligible=False,
            ).to_dict()

        request_trust_tier = (
            TRUST_TIER_SIMULATOR if _is_ingest_trusted(request) else TRUST_TIER_PUBLIC
        )
        events = store.telemetry.setdefault(pk_tel, [])
        ev_dict = payload.model_dump()
        ev_dict["resetGeneration"] = current_gen
        ev_dict["telemetryTrustTier"] = request_trust_tier
        events.append(ev_dict)

        active_gen_events = [
            ev for ev in events if int(ev.get("resetGeneration", 0)) == current_gen
        ]
        consensus = evaluate_segment_consensus(active_gen_events, now_ms=now_ms)

        # Isolate display consensus (all active events) from trusted notification domain (TRUSTED_SIMULATOR only)
        corridor_segments = store.segments.setdefault(payload.corridorId, {})
        existing_seg = corridor_segments.get(geohash)
        previous_state = (
            str(existing_seg["state"]) if existing_seg is not None else STATE_CLEAR
        )
        last_exec_arn: Optional[str] = (
            existing_seg.get("lastExecutionArn") if existing_seg is not None else None
        )
        last_event_id: Optional[str] = (
            existing_seg.get("lastEventId") if existing_seg is not None else None
        )
        existing_state_ver = (
            int(existing_seg.get("stateVersion", 0)) if existing_seg is not None else 0
        )
        existing_trans_ver = (
            int(existing_seg.get("transitionVersion", 0))
            if existing_seg is not None
            else 0
        )

        trusted_events = [
            ev for ev in active_gen_events if ev.get("telemetryTrustTier") == TRUST_TIER_SIMULATOR
        ]
        trusted_consensus = evaluate_segment_consensus(trusted_events, now_ms=now_ms)
        prev_trusted_state = (
            str(
                existing_seg.get(
                    "trustedState",
                    previous_state if existing_seg.get("trustedOrigin") is True else STATE_CLEAR,
                )
            )
            if existing_seg is not None
            else STATE_CLEAR
        )
        existing_trusted_state_ver = (
            int(
                existing_seg.get(
                    "trustedStateVersion",
                    existing_state_ver if existing_seg.get("trustedOrigin") is True else 0,
                )
            )
            if existing_seg is not None
            else 0
        )
        existing_trusted_trans_ver = (
            int(
                existing_seg.get(
                    "trustedTransitionVersion",
                    existing_trans_ver if existing_seg.get("trustedOrigin") is True else 0,
                )
            )
            if existing_seg is not None
            else 0
        )
        existing_trusted_event_id = (
            existing_seg.get("trustedEventId") if existing_seg is not None else None
        )
        existing_trusted_exec_arn = (
            existing_seg.get("trustedLastExecutionArn") if existing_seg is not None else None
        )

        state_changed = consensus.segmentState != previous_state
        next_state_ver = 1 if existing_seg is None else (existing_state_ver + 1)
        next_trans_ver = (
            (existing_trans_ver + 1) if state_changed else existing_trans_ver
        )

        trusted_state = (
            trusted_consensus.segmentState
            if request_trust_tier == TRUST_TIER_SIMULATOR
            else prev_trusted_state
        )
        trusted_state_changed = (
            request_trust_tier == TRUST_TIER_SIMULATOR
            and trusted_consensus.segmentState != prev_trusted_state
        )
        if request_trust_tier == TRUST_TIER_SIMULATOR:
            next_trusted_state_ver = existing_trusted_state_ver + 1
            next_trusted_trans_ver = (
                (existing_trusted_trans_ver + 1)
                if trusted_state_changed
                else existing_trusted_trans_ver
            )
        else:
            next_trusted_state_ver = existing_trusted_state_ver
            next_trusted_trans_ver = existing_trusted_trans_ver

        public_hazard_event = None
        trusted_hazard_event = None
        notification_eligible = False
        trusted_origin = trusted_state in NOTIFICATION_ELIGIBLE_STATES
        event_id_to_store = last_event_id
        trusted_event_id_to_store = existing_trusted_event_id

        if trusted_state_changed:
            eligible_trusted = is_notification_eligible_transition(
                prev_trusted_state, trusted_consensus.segmentState
            )
            notification_eligible = bool(
                _is_notifications_enabled_local() and eligible_trusted
            )
            trusted_evt_state_ver = (
                next_state_ver
                if (
                    state_changed
                    and trusted_consensus.segmentState == consensus.segmentState
                    and existing_trusted_state_ver == existing_state_ver
                )
                else next_trusted_state_ver
            )
            if trusted_evt_state_ver == next_state_ver:
                next_trusted_state_ver = next_state_ver
            trusted_hazard_event = build_hazard_event(
                corridor_id=payload.corridorId,
                geohash=geohash,
                km_marker=km_marker,
                previous_state=prev_trusted_state,
                new_state=trusted_consensus.segmentState,
                consensus_score=trusted_consensus.consensusScore,
                active_vehicles=trusted_consensus.activeVehiclesInSegment,
                recommended_speed_kmph=trusted_consensus.recommendedSpeedKmph,
                state_version=trusted_evt_state_ver,
                transition_version=next_trusted_trans_ver,
                reset_generation=current_gen,
                occurred_at_ms=now_ms,
                notification_eligible=notification_eligible,
                telemetry_trust_tier=TRUST_TIER_SIMULATOR,
            )
            trusted_event_id_to_store = trusted_hazard_event.eventId
            if state_changed and trusted_consensus.segmentState == consensus.segmentState:
                event_id_to_store = trusted_hazard_event.eventId

        if state_changed and trusted_hazard_event is None:
            public_hazard_event = build_hazard_event(
                corridor_id=payload.corridorId,
                geohash=geohash,
                km_marker=km_marker,
                previous_state=previous_state,
                new_state=consensus.segmentState,
                consensus_score=consensus.consensusScore,
                active_vehicles=consensus.activeVehiclesInSegment,
                recommended_speed_kmph=consensus.recommendedSpeedKmph,
                state_version=next_state_ver,
                transition_version=next_trans_ver,
                reset_generation=current_gen,
                occurred_at_ms=now_ms,
                notification_eligible=False,
                telemetry_trust_tier=TRUST_TIER_PUBLIC,
            )
            event_id_to_store = public_hazard_event.eventId

        # Commit state BEFORE simulated workflow execution
        corridor_segments[geohash] = {
            "geohash": geohash,
            "kmMarker": km_marker,
            "centerLat": center["lat"],
            "centerLon": center["lon"],
            "state": consensus.segmentState,
            "consensusScore": consensus.consensusScore,
            "activeVehicleCount": consensus.activeVehiclesInSegment,
            "avgSpeedKmph": consensus.avgSpeedKmph,
            "recommendedSpeedKmph": consensus.recommendedSpeedKmph,
            "lastUpdatedMs": now_ms,
            "lastExecutionArn": last_exec_arn,
            "stateVersion": next_state_ver,
            "transitionVersion": next_trans_ver,
            "resetGeneration": current_gen,
            "lastEventId": event_id_to_store,
            "trustedState": trusted_state,
            "trustedStateVersion": next_trusted_state_ver,
            "trustedTransitionVersion": next_trusted_trans_ver,
            "trustedEventId": trusted_event_id_to_store,
            "trustedOrigin": trusted_origin,
            "trustedLastExecutionArn": existing_trusted_exec_arn,
        }

        hazard_event = trusted_hazard_event or public_hazard_event
        execution_arn: Optional[str] = None
        if (state_changed or trusted_state_changed) and hazard_event is not None:
            valid_evt, _ = validate_hazard_event(hazard_event, now_ms=now_ms)
            if valid_evt:
                exec_id = uuid.uuid4().hex[:8]
                execution_arn = (
                    f"arn:aws:states:ap-south-1:123456789012:execution:"
                    f"FogEscalation:local-{exec_id}"
                )
                if trusted_hazard_event is not None:
                    corridor_segments[geohash]["trustedLastExecutionArn"] = execution_arn
                else:
                    corridor_segments[geohash]["lastExecutionArn"] = execution_arn

    latency_ms = max(1, int((time.perf_counter_ns() - start_ns) // 1_000_000))
    resp = TelemetryResponse(
        accepted=True,
        geohash=geohash,
        corridorId=payload.corridorId,
        segmentState=consensus.segmentState,
        previousState=(
            prev_trusted_state
            if (trusted_hazard_event is not None and not state_changed)
            else previous_state
        ),
        stateChanged=bool(state_changed or trusted_state_changed),
        consensusScore=consensus.consensusScore,
        activeVehiclesInSegment=consensus.activeVehiclesInSegment,
        falsePositiveSuppressed=consensus.falsePositiveSuppressed,
        suppressionReason=consensus.suppressionReason,
        recommendedSpeedKmph=consensus.recommendedSpeedKmph,
        stepFunctionExecutionArn=execution_arn,
        processingLatencyMs=latency_ms,
        stateVersion=next_state_ver,
        transitionVersion=(
            next_trusted_trans_ver
            if trusted_hazard_event is not None
            else next_trans_ver
        ),
        resetGeneration=current_gen,
        eventId=hazard_event.eventId if hazard_event else None,
        notificationEligible=notification_eligible,
        telemetryTrustTier=request_trust_tier,
    )
    return resp.to_dict()


@app.get("/corridor/{corridorId}/state")
def get_corridor_state(corridorId: str) -> dict[str, Any]:
    try:
        corridor_id = validate_corridor_id(corridorId)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    with store.lock:
        corridor_segments = dict(store.segments.get(corridor_id, {}))
        reset_gen = store.reset_generations.get(corridor_id, 0)

    segments: list[CorridorSegment] = []
    overall_status = STATE_CLEAR
    highest_rank = 0

    for seg in corridor_segments.values():
        state = str(seg["state"])
        rank = STATE_SEVERITY_RANK.get(state, 0)
        if rank > highest_rank:
            highest_rank = rank
            overall_status = state

        segments.append(
            CorridorSegment(
                geohash=str(seg["geohash"]),
                kmMarker=float(seg["kmMarker"]),
                center=GeoPoint(
                    lat=float(seg["centerLat"]),
                    lon=float(seg["centerLon"]),
                ),
                state=state,
                consensusScore=float(seg["consensusScore"]),
                activeVehicleCount=int(seg["activeVehicleCount"]),
                avgSpeedKmph=float(seg["avgSpeedKmph"]),
                recommendedSpeedKmph=int(seg["recommendedSpeedKmph"]),
                lastUpdatedMs=int(seg["lastUpdatedMs"]),
                lastExecutionArn=seg.get("lastExecutionArn"),
                stateVersion=int(seg.get("stateVersion", 1)),
                transitionVersion=int(seg.get("transitionVersion", 0)),
                resetGeneration=int(seg.get("resetGeneration", reset_gen)),
                lastEventId=seg.get("lastEventId"),
            )
        )

    segments.sort(key=lambda s: (s.kmMarker, s.geohash))
    corridor_name = CORRIDOR_NAMES.get(
        corridor_id, f"{corridor_id.replace('-', ' ').title()} Corridor"
    )
    resp = CorridorStateResponse(
        corridorId=corridor_id,
        corridorName=corridor_name,
        generatedAtMs=int(time.time() * 1000),
        overallStatus=overall_status,
        segments=segments,
        resetGeneration=reset_gen,
    )
    return resp.to_dict()


@app.post("/corridor/{corridorId}/reset")
def reset_corridor(corridorId: str, request: Request) -> dict[str, Any]:
    _authorize_local_reset(request)
    try:
        corridor_id = validate_corridor_id(corridorId)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if corridor_id not in _get_allowed_reset_corridors():
        raise HTTPException(
            status_code=403,
            detail=f"Reset is not permitted for corridor '{corridor_id}'.",
        )
    deleted_tel, deleted_seg, new_gen = store.reset(corridor_id)
    return ResetCorridorResponse(
        reset=True,
        corridorId=corridor_id,
        deletedTelemetryCount=deleted_tel,
        deletedSegmentCount=deleted_seg,
        resetGeneration=new_gen,
    ).to_dict()


@app.get("/voice/status")
def get_voice_status() -> dict[str, Any]:
    """Non-secret diagnostic endpoint verifying real Amazon Polly auth readiness."""
    return _resolve_local_polly_status(verify_auth=True)


@app.post("/voice/alert", response_model=None)
def post_voice_alert(payload: VoiceAlertBody, response: Response) -> dict[str, Any] | JSONResponse:
    # Only mock when MOCK_POLLY=true is explicitly opted into; never fake audio on missing creds.
    explicit_mock = os.getenv("MOCK_POLLY", "").strip().lower() in {"1", "true", "yes", "on"}
    if explicit_mock:
        polly_mode = "mock"
        polly_reason: Optional[str] = "mock_mode_enabled"
    else:
        status_info = _resolve_local_polly_status(verify_auth=False)
        if not status_info.get("credentialsConfigured"):
            return JSONResponse(
                status_code=503,
                content={
                    "error": "AWS credentials are not configured on the backend for Amazon Polly.",
                    "code": "aws_credentials_missing",
                },
                headers={
                    "X-ZeroVis-Polly-Mode": "error",
                    "X-ZeroVis-Polly-Reason": "aws_credentials_missing",
                },
            )
        polly_mode = "live"
        polly_reason = None

    try:
        result = synthesize_voice_alert(
            corridor_id=payload.corridorId,
            geohash=payload.geohash,
            state=payload.state,
            language=payload.language,
            distance_meters=payload.distanceMeters,
            recommended_speed_kmph=payload.recommendedSpeedKmph,
            force_mock=explicit_mock,
            announcement_text=payload.text,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        http_status, err_code, safe_msg = classify_polly_error(exc)
        return JSONResponse(
            status_code=http_status,
            content={"error": safe_msg, "code": err_code},
            headers={
                "X-ZeroVis-Polly-Mode": "error",
                "X-ZeroVis-Polly-Reason": err_code,
            },
        )

    response.headers["X-ZeroVis-Polly-Mode"] = polly_mode
    if polly_reason:
        response.headers["X-ZeroVis-Polly-Reason"] = polly_reason
    return result


@app.get("/corridor/weather")
def get_corridor_weather(
    lat: float = 28.2145,
    lon: float = 77.5621,
) -> dict[str, Any]:
    if not (-90.0 <= lat <= 90.0) or not (-180.0 <= lon <= 180.0):
        raise HTTPException(status_code=400, detail="Invalid lat/lon coordinates.")
    return fetch_satellite_fog_weather(lat, lon)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.local_dev.server:app", host="127.0.0.1", port=8000, reload=True)
