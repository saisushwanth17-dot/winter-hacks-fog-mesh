"""Pure-Python data models matching Section 4 locked API & Step Functions contracts."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Optional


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

        vehicle_id = str(data["vehicleId"]).strip()
        corridor_id = str(data["corridorId"]).strip()
        if not vehicle_id:
            raise ValueError("vehicleId must be a non-empty string.")
        if not corridor_id:
            raise ValueError("corridorId must be a non-empty string.")

        lat = float(data["lat"])
        lon = float(data["lon"])
        if not (-90.0 <= lat <= 90.0):
            raise ValueError("lat must be between -90 and 90.")
        if not (-180.0 <= lon <= 180.0):
            raise ValueError("lon must be between -180 and 180.")

        speed = float(data["speedKmph"])
        prev_speed = float(data["prevSpeedKmph"])
        if speed < 0.0 or prev_speed < 0.0:
            raise ValueError("speedKmph and prevSpeedKmph must be non-negative.")

        visibility = float(data["visibilityScore"])
        if not (0.0 <= visibility <= 1.0):
            raise ValueError("visibilityScore must be between 0.0 and 1.0.")

        timestamp_ms = int(data["timestampMs"])
        if timestamp_ms <= 0:
            raise ValueError("timestampMs must be a positive epoch millisecond integer.")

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
        }


@dataclass(frozen=True)
class CorridorStateResponse:
    corridorId: str
    corridorName: str
    generatedAtMs: int
    overallStatus: str
    segments: list[CorridorSegment] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "corridorId": self.corridorId,
            "corridorName": self.corridorName,
            "generatedAtMs": self.generatedAtMs,
            "overallStatus": self.overallStatus,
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

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class ResetCorridorResponse:
    reset: bool
    corridorId: str
    deletedTelemetryCount: int
    deletedSegmentCount: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
