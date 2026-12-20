"""Spatial-temporal black-fog consensus engine with exponential time decay."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Any, Optional

try:
    from backend.shared.constants import (
        DECAY_LAMBDA,
        MIN_VEHICLES_PATCHY,
        MIN_VEHICLES_PILEUP,
        RECOMMENDED_SPEED_BY_STATE,
        SCORE_PATCHY,
        SCORE_PILEUP,
        STATE_CLEAR,
        STATE_PATCHY_FOG,
        STATE_PILEUP_RISK,
        SUPPRESSION_REASON_INSUFFICIENT_VEHICLES,
        WINDOW_SEC,
    )
except ImportError:  # Flat AWS Lambda package layout
    from shared.constants import (
        DECAY_LAMBDA,
        MIN_VEHICLES_PATCHY,
        MIN_VEHICLES_PILEUP,
        RECOMMENDED_SPEED_BY_STATE,
        SCORE_PATCHY,
        SCORE_PILEUP,
        STATE_CLEAR,
        STATE_PATCHY_FOG,
        STATE_PILEUP_RISK,
        SUPPRESSION_REASON_INSUFFICIENT_VEHICLES,
        WINDOW_SEC,
    )


@dataclass(frozen=True)
class ConsensusResult:
    segmentState: str
    consensusScore: float
    activeVehiclesInSegment: int
    avgSpeedKmph: float
    recommendedSpeedKmph: int
    falsePositiveSuppressed: bool
    suppressionReason: Optional[str]


def compute_vehicle_risk(
    speed_kmph: float,
    prev_speed_kmph: float,
    visibility_score: float,
) -> float:
    """Compute normalized [0.0, 1.0] fog/pileup risk score for a single vehicle."""
    # 1. Sudden deceleration delta (60+ km/h drop saturates at 1.0)
    decel_delta = max(0.0, prev_speed_kmph - speed_kmph)
    decel_risk = min(1.0, decel_delta / 60.0)

    # 2. Low absolute speed (below 45 km/h on a 100 km/h expressway is hazardous)
    if speed_kmph < 45.0:
        low_speed_risk = max(0.0, min(1.0, (45.0 - speed_kmph) / 45.0))
    else:
        low_speed_risk = 0.0

    # 3. Low visibility (0.0 = black fog -> 1.0 risk, 1.0 = clear -> 0.0 risk)
    vis_risk = max(0.0, min(1.0, 1.0 - visibility_score))

    combined = (0.30 * decel_risk) + (0.35 * low_speed_risk) + (0.35 * vis_risk)
    return max(0.0, min(1.0, combined))


def evaluate_segment_consensus(
    events: list[dict[str, Any]],
    now_ms: Optional[int] = None,
) -> ConsensusResult:
    """Run sliding-window filtering, vehicle deduplication, time decay, and suppression."""
    current_ms = now_ms if now_ms is not None else int(time.time() * 1000)

    # Explicit 180s sliding window cutoff in Python (never rely on async DynamoDB TTL).
    # Deduplicate by vehicleId keeping only the freshest ping per unique vehicle.
    latest_by_vehicle: dict[str, dict[str, Any]] = {}
    for event in events:
        ts_ms = int(event["timestampMs"])
        age_seconds = (current_ms - ts_ms) / 1000.0
        if age_seconds > WINDOW_SEC:
            continue

        vehicle_id = str(event["vehicleId"])
        existing = latest_by_vehicle.get(vehicle_id)
        if existing is None or ts_ms > int(existing["timestampMs"]):
            latest_by_vehicle[vehicle_id] = event

    active_count = len(latest_by_vehicle)
    if active_count == 0:
        return ConsensusResult(
            segmentState=STATE_CLEAR,
            consensusScore=0.0,
            activeVehiclesInSegment=0,
            avgSpeedKmph=0.0,
            recommendedSpeedKmph=RECOMMENDED_SPEED_BY_STATE[STATE_CLEAR],
            falsePositiveSuppressed=False,
            suppressionReason=None,
        )

    weighted_risk_sum = 0.0
    speed_sum = 0.0

    for event in latest_by_vehicle.values():
        ts_ms = int(event["timestampMs"])
        age_seconds = max(0.0, (current_ms - ts_ms) / 1000.0)
        weight = math.exp(-DECAY_LAMBDA * age_seconds)

        speed = float(event["speedKmph"])
        prev_speed = float(event["prevSpeedKmph"])
        visibility = float(event["visibilityScore"])

        vehicle_risk = compute_vehicle_risk(speed, prev_speed, visibility)
        weighted_risk_sum += vehicle_risk * weight
        speed_sum += speed

    # Mean time-decayed risk across unique active vehicles so stale pings decay toward 0.
    consensus_score = round(weighted_risk_sum / active_count, 4)
    avg_speed = round(speed_sum / active_count, 1)

    # Strict False-Positive Suppression & Escalation Rules
    if active_count < MIN_VEHICLES_PATCHY:
        is_anomalous = consensus_score >= 0.25
        return ConsensusResult(
            segmentState=STATE_CLEAR,
            consensusScore=consensus_score,
            activeVehiclesInSegment=active_count,
            avgSpeedKmph=avg_speed,
            recommendedSpeedKmph=RECOMMENDED_SPEED_BY_STATE[STATE_CLEAR],
            falsePositiveSuppressed=is_anomalous,
            suppressionReason=(
                SUPPRESSION_REASON_INSUFFICIENT_VEHICLES if is_anomalous else None
            ),
        )

    if active_count >= MIN_VEHICLES_PILEUP and consensus_score >= SCORE_PILEUP:
        segment_state = STATE_PILEUP_RISK
    elif active_count >= MIN_VEHICLES_PATCHY and consensus_score >= SCORE_PATCHY:
        segment_state = STATE_PATCHY_FOG
    else:
        segment_state = STATE_CLEAR

    return ConsensusResult(
        segmentState=segment_state,
        consensusScore=consensus_score,
        activeVehiclesInSegment=active_count,
        avgSpeedKmph=avg_speed,
        recommendedSpeedKmph=RECOMMENDED_SPEED_BY_STATE[segment_state],
        falsePositiveSuppressed=False,
        suppressionReason=None,
    )
