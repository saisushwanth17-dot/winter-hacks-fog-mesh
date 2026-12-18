"""In-memory FastAPI local dev server implementing all 4 locked endpoints on port 8000."""

from __future__ import annotations

import base64
import time
import uuid
from typing import Any, Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from backend.consensus.decay import evaluate_segment_consensus
from backend.consensus.geohash import decode_center, encode, estimate_km_marker
from backend.shared.constants import (
    CORRIDOR_NAMES,
    RECOMMENDED_SPEED_BY_STATE,
    STATE_CLEAR,
    STATE_PILEUP_RISK,
    STATE_SEVERITY_RANK,
)
from backend.shared.models import (
    CorridorSegment,
    CorridorStateResponse,
    GeoPoint,
    ResetCorridorResponse,
    TelemetryResponse,
    VoiceAlertResponse,
)

# Valid minimal silent MP3 frame (MPEG-1 Layer 3, 128 kbps, 44.1 kHz, 417 bytes)
_MOCK_MP3_BYTES = b"\xff\xfb\x90\x00" + (b"\x00" * 413)
_MOCK_AUDIO_BASE64 = base64.b64encode(_MOCK_MP3_BYTES).decode("ascii")


class TelemetryBody(BaseModel):
    vehicleId: str = Field(..., min_length=1)
    corridorId: str = Field(..., min_length=1)
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    speedKmph: float = Field(..., ge=0.0)
    prevSpeedKmph: float = Field(..., ge=0.0)
    visibilityScore: float = Field(..., ge=0.0, le=1.0)
    timestampMs: int = Field(..., gt=0)


class VoiceAlertBody(BaseModel):
    corridorId: str = Field(..., min_length=1)
    geohash: str = Field(..., min_length=1)
    state: str = Field(..., min_length=1)
    language: str = Field(default="hi-IN")
    distanceMeters: int = Field(default=400, ge=0)
    recommendedSpeedKmph: int = Field(default=25, ge=0)


class InMemoryStore:
    """Thread-safe-enough in-memory store mirroring DynamoDB tables for local dev."""

    def __init__(self) -> None:
        self.telemetry: dict[str, list[dict[str, Any]]] = {}
        self.segments: dict[str, dict[str, dict[str, Any]]] = {}

    def reset(self, corridor_id: str) -> tuple[int, int]:
        prefix = f"CORRIDOR#{corridor_id}#GH#"
        tel_keys = [k for k in self.telemetry if k.startswith(prefix)]
        deleted_tel = sum(len(self.telemetry.pop(k)) for k in tel_keys)
        seg_map = self.segments.pop(corridor_id, {})
        return deleted_tel, len(seg_map)


store = InMemoryStore()

app = FastAPI(
    title="Winter Hacks Fog Mesh — Local Dev Server",
    version="1.0.0",
    description="In-memory consensus + mock Polly voice server for local frontend dev.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/telemetry")
def post_telemetry(payload: TelemetryBody) -> dict[str, Any]:
    start_ns = time.perf_counter_ns()
    now_ms = int(time.time() * 1000)

    geohash = encode(payload.lat, payload.lon)
    center = decode_center(geohash)
    km_marker = estimate_km_marker(center["lat"], center["lon"], payload.corridorId)

    pk_tel = f"CORRIDOR#{payload.corridorId}#GH#{geohash}"
    events = store.telemetry.setdefault(pk_tel, [])
    events.append(payload.model_dump())

    consensus = evaluate_segment_consensus(events, now_ms=now_ms)

    corridor_segments = store.segments.setdefault(payload.corridorId, {})
    existing_seg = corridor_segments.get(geohash)
    previous_state = (
        str(existing_seg["state"]) if existing_seg is not None else STATE_CLEAR
    )
    last_exec_arn: Optional[str] = (
        existing_seg.get("lastExecutionArn") if existing_seg is not None else None
    )
    state_changed = consensus.segmentState != previous_state

    execution_arn: Optional[str] = None
    if state_changed:
        exec_id = uuid.uuid4().hex[:8]
        execution_arn = (
            f"arn:aws:states:ap-south-1:123456789012:execution:"
            f"FogEscalation:local-{exec_id}"
        )
        last_exec_arn = execution_arn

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
    }

    latency_ms = max(1, int((time.perf_counter_ns() - start_ns) // 1_000_000))
    resp = TelemetryResponse(
        accepted=True,
        geohash=geohash,
        corridorId=payload.corridorId,
        segmentState=consensus.segmentState,
        previousState=previous_state,
        stateChanged=state_changed,
        consensusScore=consensus.consensusScore,
        activeVehiclesInSegment=consensus.activeVehiclesInSegment,
        falsePositiveSuppressed=consensus.falsePositiveSuppressed,
        suppressionReason=consensus.suppressionReason,
        recommendedSpeedKmph=consensus.recommendedSpeedKmph,
        stepFunctionExecutionArn=execution_arn,
        processingLatencyMs=latency_ms,
    )
    return resp.to_dict()


@app.get("/corridor/{corridorId}/state")
def get_corridor_state(corridorId: str) -> dict[str, Any]:
    corridor_segments = store.segments.get(corridorId, {})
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
            )
        )

    segments.sort(key=lambda s: (s.kmMarker, s.geohash))
    corridor_name = CORRIDOR_NAMES.get(
        corridorId, f"{corridorId.replace('-', ' ').title()} Corridor"
    )
    resp = CorridorStateResponse(
        corridorId=corridorId,
        corridorName=corridor_name,
        generatedAtMs=int(time.time() * 1000),
        overallStatus=overall_status,
        segments=segments,
    )
    return resp.to_dict()


@app.post("/corridor/{corridorId}/reset")
def reset_corridor(corridorId: str) -> dict[str, Any]:
    deleted_tel, deleted_seg = store.reset(corridorId)
    return ResetCorridorResponse(
        reset=True,
        corridorId=corridorId,
        deletedTelemetryCount=deleted_tel,
        deletedSegmentCount=deleted_seg,
    ).to_dict()


@app.post("/voice/alert")
def post_voice_alert(payload: VoiceAlertBody) -> dict[str, Any]:
    start_ns = time.perf_counter_ns()
    safe_speed = payload.recommendedSpeedKmph or RECOMMENDED_SPEED_BY_STATE.get(
        payload.state, 45
    )

    if payload.language == "en-IN":
        if payload.state == STATE_PILEUP_RISK:
            alert_text = (
                f"Warning! Dense black fog and pile-up risk {payload.distanceMeters} "
                f"meters ahead. Slow to {safe_speed} and turn on hazard lights."
            )
        else:
            alert_text = (
                f"Caution! Patchy fog {payload.distanceMeters} meters ahead. "
                f"Reduce speed to {safe_speed} kilometers per hour."
            )
    else:
        if payload.state == STATE_PILEUP_RISK:
            alert_text = (
                f"Chetavni! Aage {payload.distanceMeters} meter mein ghana kohra aur "
                f"pile-up khatra hai. Raftar {safe_speed} karein aur hazard light jalayein."
            )
        else:
            alert_text = (
                f"Savdhan! Aage {payload.distanceMeters} meter mein halka kohra hai. "
                f"Raftar {safe_speed} karein."
            )

    latency_ms = max(1, int((time.perf_counter_ns() - start_ns) // 1_000_000))
    return VoiceAlertResponse(
        language=payload.language,
        voiceId="Kajal",
        alertText=alert_text,
        audioBase64=_MOCK_AUDIO_BASE64,
        mimeType="audio/mpeg",
        cached=False,
        latencyMs=latency_ms,
    ).to_dict()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("backend.local_dev.server:app", host="0.0.0.0", port=8000, reload=True)
