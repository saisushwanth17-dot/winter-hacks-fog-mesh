"""Comprehensive pytest suite for GeoHash, consensus decay, and FastAPI endpoints."""

from __future__ import annotations

import json
import sys
import time
from types import ModuleType
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from backend.consensus import handler as lambda_mod
from backend.consensus.decay import evaluate_segment_consensus
from backend.consensus.geohash import decode_bbox, decode_center, encode, neighbors
from backend.local_dev.server import app, store
from backend.shared.constants import (
    STATE_CLEAR,
    STATE_PATCHY_FOG,
    STATE_PILEUP_RISK,
    SUPPRESSION_REASON_INSUFFICIENT_VEHICLES,
    WINDOW_SEC,
)


def _make_ping(
    vehicle_id: str,
    timestamp_ms: int,
    speed: float = 10.0,
    prev_speed: float = 85.0,
    visibility: float = 0.05,
    lat: float = 28.2145,
    lon: float = 77.5621,
    corridor_id: str = "yamuna-expressway",
) -> dict:
    return {
        "vehicleId": vehicle_id,
        "corridorId": corridor_id,
        "lat": lat,
        "lon": lon,
        "speedKmph": speed,
        "prevSpeedKmph": prev_speed,
        "visibilityScore": visibility,
        "timestampMs": timestamp_ms,
    }


def test_geohash_encode_decode_and_neighbors() -> None:
    gh = encode(28.2145, 77.5621, precision=6)
    assert len(gh) == 6

    min_lat, max_lat, min_lon, max_lon = decode_bbox(gh)
    assert min_lat <= 28.2145 <= max_lat
    assert min_lon <= 77.5621 <= max_lon

    center = decode_center(gh)
    assert min_lat <= center["lat"] <= max_lat
    assert min_lon <= center["lon"] <= max_lon

    nbrs = neighbors(gh)
    assert len(nbrs) == 8
    assert len(set(nbrs)) == 8
    assert gh not in nbrs


def test_single_parked_car_in_zero_visibility_is_suppressed() -> None:
    now_ms = 1_766_025_600_000
    events = [
        _make_ping(
            vehicle_id="VEH-PARKED-01",
            timestamp_ms=now_ms,
            speed=0.0,
            prev_speed=0.0,
            visibility=0.0,
        )
    ]

    result = evaluate_segment_consensus(events, now_ms=now_ms)
    assert result.segmentState == STATE_CLEAR
    assert result.activeVehiclesInSegment == 1
    assert result.falsePositiveSuppressed is True
    assert result.suppressionReason == SUPPRESSION_REASON_INSUFFICIENT_VEHICLES
    assert result.recommendedSpeedKmph == 90


def test_single_vehicle_spamming_five_pings_still_suppressed() -> None:
    now_ms = 1_766_025_600_000
    events = [
        _make_ping(
            vehicle_id="VEH-SPAM-01",
            timestamp_ms=now_ms - (i * 2_000),
            speed=5.0,
            prev_speed=90.0,
            visibility=0.05,
        )
        for i in range(5)
    ]

    result = evaluate_segment_consensus(events, now_ms=now_ms)
    assert result.activeVehiclesInSegment == 1
    assert result.segmentState == STATE_CLEAR
    assert result.falsePositiveSuppressed is True
    assert result.suppressionReason == SUPPRESSION_REASON_INSUFFICIENT_VEHICLES


def test_escalation_from_patchy_fog_to_pileup_risk() -> None:
    now_ms = 1_766_025_600_000

    # 2 independent vehicles in fog -> PATCHY_FOG
    two_cars = [
        _make_ping("VEH-1", now_ms - 5_000, speed=25.0, prev_speed=70.0, visibility=0.25),
        _make_ping("VEH-2", now_ms - 2_000, speed=22.0, prev_speed=68.0, visibility=0.22),
    ]
    patchy = evaluate_segment_consensus(two_cars, now_ms=now_ms)
    assert patchy.activeVehiclesInSegment == 2
    assert patchy.segmentState == STATE_PATCHY_FOG
    assert patchy.recommendedSpeedKmph == 45
    assert patchy.falsePositiveSuppressed is False

    # 3+ independent vehicles in severe black fog (including 10s stagger) -> PILEUP_RISK
    three_cars = [
        _make_ping("VEH-1", now_ms - 10_000, speed=12.0, prev_speed=80.0, visibility=0.10),
        _make_ping("VEH-2", now_ms - 6_000, speed=10.0, prev_speed=85.0, visibility=0.08),
        _make_ping("VEH-3", now_ms - 2_000, speed=12.0, prev_speed=90.0, visibility=0.10),
    ]
    pileup = evaluate_segment_consensus(three_cars, now_ms=now_ms)
    assert pileup.activeVehiclesInSegment == 3
    assert pileup.segmentState == STATE_PILEUP_RISK
    assert pileup.consensusScore >= 0.72
    assert pileup.recommendedSpeedKmph == 25
    assert pileup.falsePositiveSuppressed is False


def test_stale_telemetry_decays_and_expires_back_to_clear() -> None:
    base_ms = 1_766_025_600_000
    events = [
        _make_ping("VEH-1", base_ms, speed=10.0, prev_speed=85.0, visibility=0.08),
        _make_ping("VEH-2", base_ms, speed=12.0, prev_speed=88.0, visibility=0.10),
        _make_ping("VEH-3", base_ms, speed=8.0, prev_speed=90.0, visibility=0.05),
    ]

    # Fresh -> PILEUP_RISK
    fresh = evaluate_segment_consensus(events, now_ms=base_ms)
    assert fresh.segmentState == STATE_PILEUP_RISK

    # After 90s (within 180s window, but decayed by exp(-0.01155 * 90) ~ 0.353) -> CLEAR
    decayed = evaluate_segment_consensus(events, now_ms=base_ms + 90_000)
    assert decayed.consensusScore < 0.45
    assert decayed.segmentState == STATE_CLEAR

    # After > 180s -> discarded completely in Python
    expired = evaluate_segment_consensus(
        events, now_ms=base_ms + (WINDOW_SEC + 5) * 1000
    )
    assert expired.activeVehiclesInSegment == 0
    assert expired.consensusScore == 0.0
    assert expired.segmentState == STATE_CLEAR


def test_fastapi_end_to_end_lifecycle() -> None:
    corridor_id = "yamuna-expressway"
    store.reset(corridor_id)
    client = TestClient(app)
    now_ms = int(time.time() * 1000)

    # 1. Single parked car -> suppressed CLEAR
    r1 = client.post(
        "/telemetry",
        json=_make_ping(
            "VEH-SOLO", now_ms, speed=0.0, prev_speed=0.0, visibility=0.0
        ),
    )
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["accepted"] is True
    assert d1["segmentState"] == STATE_CLEAR
    assert d1["falsePositiveSuppressed"] is True
    assert d1["suppressionReason"] == SUPPRESSION_REASON_INSUFFICIENT_VEHICLES
    assert d1["activeVehiclesInSegment"] == 1

    # 2. Second & third vehicles -> escalates to PILEUP_RISK
    r2 = client.post(
        "/telemetry",
        json=_make_ping(
            "VEH-CONVOY-2", now_ms, speed=12.0, prev_speed=85.0, visibility=0.08
        ),
    )
    assert r2.status_code == 200
    assert r2.json()["segmentState"] == STATE_PATCHY_FOG

    r3 = client.post(
        "/telemetry",
        json=_make_ping(
            "VEH-CONVOY-3", now_ms, speed=10.0, prev_speed=90.0, visibility=0.05
        ),
    )
    assert r3.status_code == 200
    d3 = r3.json()
    assert d3["segmentState"] == STATE_PILEUP_RISK
    assert d3["stateChanged"] is True
    assert d3["recommendedSpeedKmph"] == 25
    assert d3["stepFunctionExecutionArn"] is not None

    # 3. GET /corridor/{corridorId}/state reflects PILEUP_RISK
    state_resp = client.get(f"/corridor/{corridor_id}/state")
    assert state_resp.status_code == 200
    state_data = state_resp.json()
    assert state_data["corridorId"] == corridor_id
    assert state_data["overallStatus"] == STATE_PILEUP_RISK
    assert len(state_data["segments"]) == 1
    assert state_data["segments"][0]["state"] == STATE_PILEUP_RISK

    # 4. POST /voice/alert returns valid Base64 MP3 via polly_service
    with patch.dict("os.environ", {"MOCK_POLLY": "true"}):
        voice_resp = client.post(
            "/voice/alert",
            json={
                "corridorId": corridor_id,
                "geohash": d3["geohash"],
                "state": STATE_PILEUP_RISK,
                "language": "hi-IN",
                "distanceMeters": 400,
                "recommendedSpeedKmph": 25,
            },
        )
        assert voice_resp.status_code == 200
        v_data = voice_resp.json()
        assert v_data["voiceId"] == "Kajal"
        assert v_data["mimeType"] == "audio/mpeg"
        assert len(v_data["audioBase64"]) > 0
        assert "400" in v_data["alertText"]

        clear_voice = client.post(
            "/voice/alert",
            json={
                "corridorId": corridor_id,
                "geohash": d3["geohash"],
                "state": STATE_CLEAR,
                "language": "en-IN",
                "distanceMeters": 500,
                "recommendedSpeedKmph": 80,
            },
        )
        assert clear_voice.status_code == 200
        assert "All clear" in clear_voice.json()["alertText"]

        bad_speed_voice = client.post(
            "/voice/alert",
            json={
                "corridorId": corridor_id,
                "geohash": d3["geohash"],
                "state": STATE_PILEUP_RISK,
                "language": "hi-IN",
                "distanceMeters": 400,
                "recommendedSpeedKmph": 0,
            },
        )
        assert bad_speed_voice.status_code == 422

    # 5. Disallowed corridor reset returns 403; allowed corridor clears everything
    forbidden_reset = client.post("/corridor/unknown-corridor/reset")
    assert forbidden_reset.status_code == 403

    reset_resp = client.post(f"/corridor/{corridor_id}/reset")
    assert reset_resp.status_code == 200
    assert reset_resp.json()["reset"] is True

    after_reset = client.get(f"/corridor/{corridor_id}/state")
    assert after_reset.status_code == 200
    assert after_reset.json()["overallStatus"] == STATE_CLEAR
    assert after_reset.json()["segments"] == []


def test_lambda_handlers_with_mocked_aws(monkeypatch) -> None:
    """Verify Lambda handler routing, CORS headers, DynamoDB & Step Functions wiring."""
    # Provide lightweight stub for boto3.dynamodb.conditions.Key if boto3 is absent locally
    fake_cond = ModuleType("boto3.dynamodb.conditions")

    class _FakeKey:
        def __init__(self, name: str) -> None:
            self.name = name

        def eq(self, value: str) -> tuple[str, str]:
            return (self.name, value)

    fake_cond.Key = _FakeKey
    fake_ddb_mod = ModuleType("boto3.dynamodb")
    fake_ddb_mod.conditions = fake_cond
    fake_boto3 = ModuleType("boto3")
    fake_boto3.dynamodb = fake_ddb_mod

    monkeypatch.setitem(sys.modules, "boto3", fake_boto3)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb", fake_ddb_mod)
    monkeypatch.setitem(sys.modules, "boto3.dynamodb.conditions", fake_cond)
    monkeypatch.setenv(
        "STATE_MACHINE_ARN",
        "arn:aws:states:ap-south-1:123456789012:stateMachine:FogEscalationStateMachine",
    )

    now_ms = int(time.time() * 1000)
    telemetry_items: list[dict] = []
    segment_items: dict[tuple[str, str], dict] = {}

    tel_table = MagicMock()
    tel_table.put_item.side_effect = lambda Item: telemetry_items.append(Item)
    tel_table.query.side_effect = lambda **kwargs: {"Items": list(telemetry_items)}

    seg_table = MagicMock()
    seg_table.get_item.side_effect = lambda Key: {
        "Item": segment_items.get((Key["PK"], Key["SK"]))
    }

    def _seg_put_item(**kwargs):
        item = kwargs["Item"]
        assert "ConditionExpression" in kwargs
        assert "attribute_not_exists(lastUpdatedMs)" in kwargs["ConditionExpression"]
        segment_items[(item["PK"], item["SK"])] = item

    seg_table.put_item.side_effect = _seg_put_item
    seg_table.query.side_effect = lambda **kwargs: {"Items": list(segment_items.values())}

    fake_ddb = MagicMock()
    fake_ddb.Table.side_effect = lambda name: (
        tel_table if "Telemetry" in name else seg_table
    )

    fake_sfn = MagicMock()
    fake_sfn.start_execution.return_value = {
        "executionArn": "arn:aws:states:ap-south-1:123456789012:execution:FogEscalation:exec-test"
    }

    with (
        patch.object(lambda_mod, "_get_dynamodb", return_value=fake_ddb),
        patch.object(lambda_mod, "_get_sfn_client", return_value=fake_sfn),
    ):
        # Single parked car -> suppressed CLEAR, no Step Functions call
        resp1 = lambda_mod.lambda_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/telemetry",
                "body": json.dumps(
                    _make_ping("VEH-1", now_ms, speed=0.0, prev_speed=0.0, visibility=0.0)
                ),
            },
            None,
        )
        assert resp1["statusCode"] == 200
        assert resp1["headers"]["Access-Control-Allow-Origin"] == "*"
        body1 = json.loads(resp1["body"])
        assert body1["falsePositiveSuppressed"] is True
        assert body1["stateChanged"] is False
        assert fake_sfn.start_execution.call_count == 0

        # Add 2nd vehicle -> escalates to PATCHY_FOG & triggers Step Functions
        resp2 = lambda_mod.lambda_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/telemetry",
                "body": json.dumps(
                    _make_ping("VEH-2", now_ms, speed=12.0, prev_speed=85.0, visibility=0.08)
                ),
            },
            None,
        )
        assert resp2["statusCode"] == 200
        body2 = json.loads(resp2["body"])
        assert body2["segmentState"] == STATE_PATCHY_FOG
        assert body2["stateChanged"] is True
        assert body2["stepFunctionExecutionArn"] is not None
        assert fake_sfn.start_execution.call_count == 1

        # GET /corridor/yamuna-expressway/state
        state_resp = lambda_mod.lambda_handler(
            {
                "requestContext": {"http": {"method": "GET"}},
                "rawPath": "/corridor/yamuna-expressway/state",
                "pathParameters": {"corridorId": "yamuna-expressway"},
            },
            None,
        )
        assert state_resp["statusCode"] == 200
        assert state_resp["headers"]["Access-Control-Allow-Origin"] == "*"
        state_body = json.loads(state_resp["body"])
        assert state_body["overallStatus"] == STATE_PATCHY_FOG
        assert len(state_body["segments"]) == 1

        # Bad payload returns 400 with CORS headers
        bad_resp = lambda_mod.lambda_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/telemetry",
                "body": "{bad json",
            },
            None,
        )
        assert bad_resp["statusCode"] == 400
        assert bad_resp["headers"]["Access-Control-Allow-Origin"] == "*"

        # Stale conditional write failure is handled gracefully without 500
        class ConditionalCheckFailedException(Exception):
            pass

        seg_table.put_item.side_effect = ConditionalCheckFailedException("stale")
        stale_resp = lambda_mod.lambda_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/telemetry",
                "body": json.dumps(
                    _make_ping("VEH-3", now_ms, speed=10.0, prev_speed=90.0, visibility=0.05)
                ),
            },
            None,
        )
        assert stale_resp["statusCode"] == 200
        assert json.loads(stale_resp["body"])["stateChanged"] is False
        seg_table.put_item.side_effect = _seg_put_item

        # Reset allowlist: unknown -> 403, yamuna-expressway -> 200
        forb_resp = lambda_mod.lambda_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/corridor/evil-corridor/reset",
                "pathParameters": {"corridorId": "evil-corridor"},
            },
            None,
        )
        assert forb_resp["statusCode"] == 403
        assert forb_resp["headers"]["Access-Control-Allow-Origin"] == "*"

        # Internal 500 errors are sanitized (never leak raw exception text)
        seg_table.query.side_effect = RuntimeError("secret-table-arn-leak")
        err_resp = lambda_mod.lambda_handler(
            {
                "requestContext": {"http": {"method": "GET"}},
                "rawPath": "/corridor/yamuna-expressway/state",
                "pathParameters": {"corridorId": "yamuna-expressway"},
            },
            None,
        )
        assert err_resp["statusCode"] == 500
        assert "secret-table-arn-leak" not in err_resp["body"]
        assert json.loads(err_resp["body"])["error"] == "Internal server error"

