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
    LIFECYCLE_SK,
    STATE_CLEAR,
    STATE_PATCHY_FOG,
    STATE_PILEUP_RISK,
    SUPPRESSION_REASON_INSUFFICIENT_VEHICLES,
    TRUST_TIER_PUBLIC,
    TRUST_TIER_SIMULATOR,
    WINDOW_SEC,
)
from backend.shared.models import (
    build_hazard_event,
    validate_hazard_event,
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


def test_fastapi_end_to_end_lifecycle(monkeypatch) -> None:
    corridor_id = "yamuna-expressway"
    store.reset(corridor_id)
    store.reset_generations.pop(corridor_id, None)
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
    assert d1["stateVersion"] == 1
    assert d1["notificationEligible"] is False

    # 2. Second & third vehicles -> escalates to PILEUP_RISK
    r2 = client.post(
        "/telemetry",
        json=_make_ping(
            "VEH-CONVOY-2", now_ms, speed=12.0, prev_speed=85.0, visibility=0.08
        ),
    )
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["segmentState"] == STATE_PATCHY_FOG
    assert d2["stateVersion"] == 2
    assert d2["transitionVersion"] == 1
    assert d2["eventId"] is not None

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
    assert d3["stateVersion"] == 3
    assert d3["transitionVersion"] == 2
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
    assert state_data["segments"][0]["stateVersion"] == 3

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

    # 5. Reset is fail-closed without token; allowed with X-Reset-Token; unknown corridor -> 403
    unauth_reset = client.post(f"/corridor/{corridor_id}/reset")
    assert unauth_reset.status_code == 403

    monkeypatch.setenv("RESET_AUTH_TOKEN", "test-reset-secret")
    missing_hdr_reset = client.post(f"/corridor/{corridor_id}/reset")
    assert missing_hdr_reset.status_code == 401

    forbidden_reset = client.post(
        "/corridor/unknown-corridor/reset",
        headers={"X-Reset-Token": "test-reset-secret"},
    )
    assert forbidden_reset.status_code == 403

    reset_resp = client.post(
        f"/corridor/{corridor_id}/reset",
        headers={"X-Reset-Token": "test-reset-secret"},
    )
    assert reset_resp.status_code == 200
    assert reset_resp.json()["reset"] is True
    assert reset_resp.json()["resetGeneration"] == 1

    after_reset = client.get(f"/corridor/{corridor_id}/state")
    assert after_reset.status_code == 200
    assert after_reset.json()["overallStatus"] == STATE_CLEAR
    assert after_reset.json()["segments"] == []
    assert after_reset.json()["resetGeneration"] == 1


def _install_mock_aws(monkeypatch):
    """Build a stateful DynamoDB + Step Functions test double supporting conditional expressions."""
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

    class ConditionalCheckFailedException(Exception):
        pass

    telemetry_items: dict[tuple[str, str], dict] = {}
    segment_items: dict[tuple[str, str], dict] = {}
    call_log: list[str] = []

    class _BatchWriter:
        def __init__(self, backing: dict[tuple[str, str], dict]) -> None:
            self.backing = backing

        def __enter__(self):
            return self

        def __exit__(self, exc_type, exc, tb):
            return False

        def delete_item(self, Key: dict) -> None:
            self.backing.pop((Key["PK"], Key["SK"]), None)

    tel_table = MagicMock()

    def _tel_put_item(**kwargs):
        call_log.append("tel.put_item")
        item = dict(kwargs["Item"])
        telemetry_items[(item["PK"], item["SK"])] = item

    def _tel_query(**kwargs):
        cond = kwargs.get("KeyConditionExpression")
        pk_val = cond[1] if isinstance(cond, tuple) else None
        items = [
            dict(v)
            for (pk, _sk), v in telemetry_items.items()
            if pk_val is None or pk == pk_val
        ]
        return {"Items": items}

    tel_table.put_item.side_effect = _tel_put_item
    tel_table.query.side_effect = _tel_query
    tel_table.batch_writer.side_effect = lambda: _BatchWriter(telemetry_items)

    seg_table = MagicMock()

    def _seg_get_item(Key: dict):
        item = segment_items.get((Key["PK"], Key["SK"]))
        return {"Item": dict(item)} if item is not None else {}

    def _seg_put_item(**kwargs):
        call_log.append("seg.put_item")
        item = dict(kwargs["Item"])
        key = (item["PK"], item["SK"])
        cond = kwargs.get("ConditionExpression", "")
        vals = kwargs.get("ExpressionAttributeValues") or {}
        existing = segment_items.get(key)

        if cond == "attribute_not_exists(PK)":
            if existing is not None:
                raise ConditionalCheckFailedException("item exists")
        elif "attribute_not_exists(stateVersion)" in cond:
            if existing is None or "stateVersion" in existing:
                raise ConditionalCheckFailedException("legacy condition failed")
        elif "stateVersion = :expectedVer" in cond:
            if existing is None:
                raise ConditionalCheckFailedException("missing item")
            if int(existing.get("stateVersion", -1)) != int(vals[":expectedVer"]):
                raise ConditionalCheckFailedException("version mismatch")
            if "resetGeneration" in existing and int(existing["resetGeneration"]) != int(
                vals[":expectedGen"]
            ):
                raise ConditionalCheckFailedException("generation mismatch")
        segment_items[key] = item

    def _seg_update_item(**kwargs):
        call_log.append("seg.update_item")
        key = (kwargs["Key"]["PK"], kwargs["Key"]["SK"])
        expr = kwargs.get("UpdateExpression", "")
        cond = kwargs.get("ConditionExpression", "")
        vals = kwargs.get("ExpressionAttributeValues") or {}
        existing = dict(segment_items.get(key) or {"PK": key[0], "SK": key[1]})

        if cond == "resetGeneration = :gen":
            if int(existing.get("resetGeneration", -1)) != int(vals[":gen"]):
                raise ConditionalCheckFailedException("reset gen mismatch")
        elif cond == "stateVersion = :ver AND resetGeneration = :gen":
            if int(existing.get("stateVersion", -1)) != int(vals[":ver"]) or int(
                existing.get("resetGeneration", -1)
            ) != int(vals[":gen"]):
                raise ConditionalCheckFailedException("state version mismatch")

        if "if_not_exists(resetGeneration, :zero) + :one" in expr:
            existing["resetGeneration"] = int(existing.get("resetGeneration", 0)) + 1
            existing["resetInProgress"] = bool(vals.get(":true", True))
            existing["lastResetStartedAtMs"] = vals.get(":now")
            existing["corridorId"] = vals.get(":cid")
        if "resetInProgress = :false" in expr:
            existing["resetInProgress"] = False
            existing["resetPartialFailure"] = False
            existing["lastResetCompletedAtMs"] = vals.get(":done")
        elif "resetPartialFailure = :true" in expr:
            existing["resetInProgress"] = True
            existing["resetPartialFailure"] = True
            existing["lastResetError"] = vals.get(":err")
        if "lastExecutionArn = :arn" in expr:
            existing["lastExecutionArn"] = vals[":arn"]
            existing["workflowDispatchPending"] = False
        if "workflowDispatchPending = :true" in expr:
            existing["workflowDispatchPending"] = True

        segment_items[key] = existing
        return {"Attributes": dict(existing)}

    def _seg_query(**kwargs):
        cond = kwargs.get("KeyConditionExpression")
        pk_val = cond[1] if isinstance(cond, tuple) else None
        items = [
            dict(v)
            for (pk, _sk), v in segment_items.items()
            if pk_val is None or pk == pk_val
        ]
        return {"Items": items}

    seg_table.get_item.side_effect = _seg_get_item
    seg_table.put_item.side_effect = _seg_put_item
    seg_table.update_item.side_effect = _seg_update_item
    seg_table.query.side_effect = _seg_query
    seg_table.batch_writer.side_effect = lambda: _BatchWriter(segment_items)

    def _deserialize_attr(attr: dict):
        if "NULL" in attr:
            return None
        if "BOOL" in attr:
            return attr["BOOL"]
        if "N" in attr:
            num = attr["N"]
            return int(num) if "." not in num else float(num)
        if "S" in attr:
            return attr["S"]
        if "M" in attr:
            return {k: _deserialize_attr(v) for k, v in attr["M"].items()}
        if "L" in attr:
            return [_deserialize_attr(v) for v in attr["L"]]
        return None

    def _transact_write_items(TransactItems: list):
        cc = TransactItems[0]["ConditionCheck"]
        put = TransactItems[1]["Put"]
        lc_key = (cc["Key"]["PK"]["S"], cc["Key"]["SK"]["S"])
        lc_item = segment_items.get(lc_key)
        expected_gen = _deserialize_attr(cc["ExpressionAttributeValues"][":lcGen"])
        if lc_item is None:
            if int(expected_gen) != 0:
                raise ConditionalCheckFailedException("lifecycle missing")
        else:
            if int(lc_item.get("resetGeneration", 0)) != int(expected_gen):
                raise ConditionalCheckFailedException("lifecycle gen changed atomically")
            if lc_item.get("resetInProgress") is True:
                raise ConditionalCheckFailedException("lifecycle reset in progress")

        item = {k: _deserialize_attr(v) for k, v in put["Item"].items()}
        expr_vals = {
            k: _deserialize_attr(v)
            for k, v in (put.get("ExpressionAttributeValues") or {}).items()
        }
        seg_table.put_item(
            Item=item,
            ConditionExpression=put["ConditionExpression"],
            **(
                {"ExpressionAttributeValues": expr_vals}
                if expr_vals
                else {}
            ),
        )

    fake_ddb = MagicMock()
    fake_ddb.Table.side_effect = lambda name: (
        tel_table if "Telemetry" in name else seg_table
    )
    fake_ddb.meta.client.transact_write_items.side_effect = _transact_write_items

    fake_sfn = MagicMock()

    def _sfn_start(**kwargs):
        call_log.append("sfn.start_execution")
        return {
            "executionArn": "arn:aws:states:ap-south-1:123456789012:execution:FogEscalation:exec-test"
        }

    fake_sfn.start_execution.side_effect = _sfn_start

    return (
        fake_ddb,
        fake_sfn,
        tel_table,
        seg_table,
        telemetry_items,
        segment_items,
        call_log,
        ConditionalCheckFailedException,
    )


def test_lambda_handlers_with_mocked_aws(monkeypatch) -> None:
    """Verify Lambda handler routing, CORS headers, DynamoDB & Step Functions wiring."""
    (
        fake_ddb,
        fake_sfn,
        _tel_table,
        seg_table,
        _telemetry_items,
        _segment_items,
        _call_log,
        ConditionalCheckFailedException,
    ) = _install_mock_aws(monkeypatch)
    now_ms = int(time.time() * 1000)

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
        assert body1["stateVersion"] == 1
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
        assert body2["stateVersion"] == 2
        assert body2["transitionVersion"] == 1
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

        # Stale conditional write failure exhausted retries -> graceful 200 without SFN dispatch
        orig_put = seg_table.put_item.side_effect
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
        stale_body = json.loads(stale_resp["body"])
        assert stale_body["accepted"] is False
        assert stale_body["stateChanged"] is False
        assert fake_sfn.start_execution.call_count == 1
        seg_table.put_item.side_effect = orig_put

        # Reset fail-closed without token; 403 for disallowed corridor even with valid token
        monkeypatch.setenv("RESET_AUTH_TOKEN", "reset-secret-123")
        forb_resp = lambda_mod.lambda_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/corridor/evil-corridor/reset",
                "pathParameters": {"corridorId": "evil-corridor"},
                "headers": {"X-Reset-Token": "reset-secret-123"},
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


def test_authoritative_write_before_sfn_and_versioning(monkeypatch) -> None:
    """Segment conditional put MUST commit before sfn.start_execution, with monotonic versions."""
    fake_ddb, fake_sfn, _tel, _seg, _tems, seg_items, call_log, _exc = _install_mock_aws(
        monkeypatch
    )
    now_ms = int(time.time() * 1000)

    with (
        patch.object(lambda_mod, "_get_dynamodb", return_value=fake_ddb),
        patch.object(lambda_mod, "_get_sfn_client", return_value=fake_sfn),
    ):
        for idx, vid in enumerate(("VEH-1", "VEH-2", "VEH-3", "VEH-4"), start=1):
            resp = lambda_mod.telemetry_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "rawPath": "/telemetry",
                    "body": json.dumps(
                        _make_ping(vid, now_ms + idx, speed=10.0, prev_speed=85.0, visibility=0.06)
                    ),
                },
                None,
            )
            assert resp["statusCode"] == 200
            body = json.loads(resp["body"])
            assert body["stateVersion"] == idx

        # VEH-2 escalated CLEAR->PATCHY_FOG (tver=1), VEH-3 escalated PATCHY_FOG->PILEUP_RISK (tver=2),
        # VEH-4 stayed PILEUP_RISK (tver remains 2, no duplicate SFN execution).
        seg_key = next(k for k in seg_items if k[1].startswith("GH#"))
        seg = seg_items[seg_key]
        assert int(seg["stateVersion"]) == 4
        assert int(seg["transitionVersion"]) == 2
        assert fake_sfn.start_execution.call_count == 2

        # Verify authoritative ordering: every sfn.start_execution comes strictly AFTER a seg.put_item
        sfn_indices = [i for i, c in enumerate(call_log) if c == "sfn.start_execution"]
        for sfn_idx in sfn_indices:
            assert call_log[sfn_idx - 1] == "seg.put_item"

        sfn_input = json.loads(fake_sfn.start_execution.call_args_list[-1].kwargs["input"])
        assert sfn_input["stateVersion"] == 3
        assert sfn_input["transitionVersion"] == 2
        assert sfn_input["resetGeneration"] == 0
        assert sfn_input["expiresAtMs"] == sfn_input["occurredAtMs"] + WINDOW_SEC * 1000
        assert sfn_input["simulation"] is True
        ok, err = validate_hazard_event(sfn_input, now_ms=sfn_input["occurredAtMs"])
        assert ok is True, err


def test_concurrent_write_bounded_retry_and_legacy_migration(monkeypatch) -> None:
    """Verify retry recovery on single conditional failure AND seamless migration of unversioned rows."""
    fake_ddb, fake_sfn, _tel, seg_table, _tems, seg_items, _log, CondExc = _install_mock_aws(
        monkeypatch
    )
    now_ms = int(time.time() * 1000)
    gh = encode(28.2145, 77.5621)

    # Pre-seed legacy unversioned item (no stateVersion / resetGeneration / transitionVersion)
    seg_items[("CORRIDOR#yamuna-expressway", f"GH#{gh}")] = {
        "PK": "CORRIDOR#yamuna-expressway",
        "SK": f"GH#{gh}",
        "corridorId": "yamuna-expressway",
        "geohash": gh,
        "state": STATE_CLEAR,
        "lastUpdatedMs": now_ms - 5_000,
    }

    orig_put = seg_table.put_item.side_effect
    attempts = {"count": 0}

    def _flaky_once(**kwargs):
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise CondExc("simulated concurrent ping race")
        return orig_put(**kwargs)

    seg_table.put_item.side_effect = _flaky_once

    with (
        patch.object(lambda_mod, "_get_dynamodb", return_value=fake_ddb),
        patch.object(lambda_mod, "_get_sfn_client", return_value=fake_sfn),
    ):
        resp = lambda_mod.telemetry_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/telemetry",
                "body": json.dumps(_make_ping("VEH-LEGACY", now_ms)),
            },
            None,
        )
        assert resp["statusCode"] == 200
        body = json.loads(resp["body"])
        assert body["accepted"] is True
        assert body["stateVersion"] == 1
        assert attempts["count"] == 2


def test_reset_generation_lifecycle_and_stale_isolation(monkeypatch) -> None:
    """Verify META#LIFECYCLE persists resetGeneration, is hidden from segments[], and blocks mid-reset races."""
    fake_ddb, fake_sfn, _tel, _seg, telemetry_items, seg_items, _log, _exc = _install_mock_aws(
        monkeypatch
    )
    monkeypatch.setenv("RESET_AUTH_TOKEN", "op-secret")
    now_ms = int(time.time() * 1000)

    with (
        patch.object(lambda_mod, "_get_dynamodb", return_value=fake_ddb),
        patch.object(lambda_mod, "_get_sfn_client", return_value=fake_sfn),
    ):
        for vid in ("VEH-A", "VEH-B"):
            lambda_mod.telemetry_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "rawPath": "/telemetry",
                    "body": json.dumps(
                        _make_ping(vid, now_ms, speed=10.0, prev_speed=85.0, visibility=0.05)
                    ),
                },
                None,
            )

        reset_resp = lambda_mod.reset_corridor_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/corridor/yamuna-expressway/reset",
                "pathParameters": {"corridorId": "yamuna-expressway"},
                "headers": {"X-Reset-Token": "op-secret"},
            },
            None,
        )
        assert reset_resp["statusCode"] == 200
        reset_body = json.loads(reset_resp["body"])
        assert reset_body["resetGeneration"] == 1
        assert reset_body["deletedTelemetryCount"] == 2
        assert reset_body["deletedSegmentCount"] == 1
        assert ("CORRIDOR#yamuna-expressway", LIFECYCLE_SK) in seg_items
        assert len(telemetry_items) == 0

        # GET /state must NOT return META#LIFECYCLE inside segments[]
        state_resp = lambda_mod.get_state_handler(
            {
                "requestContext": {"http": {"method": "GET"}},
                "rawPath": "/corridor/yamuna-expressway/state",
                "pathParameters": {"corridorId": "yamuna-expressway"},
            },
            None,
        )
        state_body = json.loads(state_resp["body"])
        assert state_body["segments"] == []
        assert state_body["resetGeneration"] == 1

        # Simulate mid-reset telemetry arrival -> rejected safely without recreating state
        seg_items[("CORRIDOR#yamuna-expressway", LIFECYCLE_SK)]["resetInProgress"] = True
        mid_resp = lambda_mod.telemetry_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/telemetry",
                "body": json.dumps(_make_ping("VEH-RACE", now_ms + 50)),
            },
            None,
        )
        mid_body = json.loads(mid_resp["body"])
        assert mid_body["accepted"] is False
        assert mid_body["suppressionReason"] == "Corridor reset in progress"
        assert len([k for k in seg_items if k[1].startswith("GH#")]) == 0


def test_sfn_dispatch_failure_preserves_committed_state(monkeypatch) -> None:
    """If Step Functions fails AFTER commit, segment remains committed and pending flag is set."""
    fake_ddb, fake_sfn, _tel, _seg, _tems, seg_items, _log, _exc = _install_mock_aws(
        monkeypatch
    )
    fake_sfn.start_execution.side_effect = RuntimeError("sfn-internal-error-arn")
    now_ms = int(time.time() * 1000)

    with (
        patch.object(lambda_mod, "_get_dynamodb", return_value=fake_ddb),
        patch.object(lambda_mod, "_get_sfn_client", return_value=fake_sfn),
    ):
        for vid in ("VEH-1", "VEH-2"):
            resp = lambda_mod.telemetry_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "rawPath": "/telemetry",
                    "body": json.dumps(
                        _make_ping(vid, now_ms, speed=10.0, prev_speed=85.0, visibility=0.05)
                    ),
                },
                None,
            )

        body = json.loads(resp["body"])
        assert resp["statusCode"] == 200
        assert body["accepted"] is True
        assert body["segmentState"] == STATE_PATCHY_FOG
        assert body["stepFunctionExecutionArn"] is None
        assert body["workflowDispatchError"] == "Step Functions dispatch failed"
        assert "sfn-internal-error-arn" not in resp["body"]
        seg_key = next(k for k in seg_items if k[1].startswith("GH#"))
        assert seg_items[seg_key]["workflowDispatchPending"] is True


def test_reset_auth_and_telemetry_notification_trust_boundary(monkeypatch) -> None:
    """Reset requires valid server token; public telemetry cannot self-authorize push notifications."""
    fake_ddb, fake_sfn, _tel, _seg, _tems, _segs, _log, _exc = _install_mock_aws(
        monkeypatch
    )
    now_ms = int(time.time() * 1000)

    with (
        patch.object(lambda_mod, "_get_dynamodb", return_value=fake_ddb),
        patch.object(lambda_mod, "_get_sfn_client", return_value=fake_sfn),
    ):
        # 1. Reset fails closed when RESET_AUTH_TOKEN is unset
        monkeypatch.delenv("RESET_AUTH_TOKEN", raising=False)
        monkeypatch.delenv("LOCAL_DEV_MOCK_AUTH", raising=False)
        r_disabled = lambda_mod.reset_corridor_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "rawPath": "/corridor/yamuna-expressway/reset",
                "pathParameters": {"corridorId": "yamuna-expressway"},
            },
            None,
        )
        assert r_disabled["statusCode"] == 403

        # 2. Reset rejects missing (401) and wrong (403) tokens, accepts Bearer & X-Reset-Token (200)
        monkeypatch.setenv("RESET_AUTH_TOKEN", "strong-token")
        assert (
            lambda_mod.reset_corridor_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "pathParameters": {"corridorId": "yamuna-expressway"},
                },
                None,
            )["statusCode"]
            == 401
        )
        assert (
            lambda_mod.reset_corridor_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "pathParameters": {"corridorId": "yamuna-expressway"},
                    "headers": {"X-Reset-Token": "wrong"},
                },
                None,
            )["statusCode"]
            == 403
        )
        assert (
            lambda_mod.reset_corridor_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "pathParameters": {"corridorId": "yamuna-expressway"},
                    "headers": {"Authorization": "Bearer strong-token"},
                },
                None,
            )["statusCode"]
            == 200
        )

        # 3. Untrusted public telemetry NEVER mixes with trusted telemetry for notifications
        monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
        monkeypatch.setenv("TELEMETRY_INGEST_TOKEN", "ingest-secret")
        ping_spoof = _make_ping("VEH-SPOOF-1", now_ms, speed=10.0, prev_speed=85.0, visibility=0.05)
        ping_spoof["notificationEligible"] = True
        lambda_mod.telemetry_handler(
            {"requestContext": {"http": {"method": "POST"}}, "body": json.dumps(ping_spoof)},
            None,
        )
        ping_spoof2 = _make_ping("VEH-SPOOF-2", now_ms, speed=10.0, prev_speed=85.0, visibility=0.05)
        ping_spoof2["notificationEligible"] = True
        unauth_escal = json.loads(
            lambda_mod.telemetry_handler(
                {"requestContext": {"http": {"method": "POST"}}, "body": json.dumps(ping_spoof2)},
                None,
            )["body"]
        )
        assert unauth_escal["segmentState"] == STATE_PATCHY_FOG
        assert unauth_escal["notificationEligible"] is False
        assert unauth_escal["telemetryTrustTier"] == TRUST_TIER_PUBLIC

        # 3b. A single trusted simulator ping on top of 2 public pings STILL cannot authorize notifications
        single_trusted_mixed = json.loads(
            lambda_mod.telemetry_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "headers": {"X-Telemetry-Ingest-Token": "ingest-secret"},
                    "body": json.dumps(
                        _make_ping("VEH-TRUST-1", now_ms, speed=8.0, prev_speed=90.0, visibility=0.05)
                    ),
                },
                None,
            )["body"]
        )
        assert single_trusted_mixed["segmentState"] == STATE_PILEUP_RISK
        assert single_trusted_mixed["telemetryTrustTier"] == TRUST_TIER_SIMULATOR
        assert single_trusted_mixed["notificationEligible"] is False

        # 4. Reset to new generation; 2+ independent TRUSTED_SIMULATOR pings authorize notificationEligible=True
        lambda_mod.reset_corridor_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "pathParameters": {"corridorId": "yamuna-expressway"},
                "headers": {"X-Reset-Token": "strong-token"},
            },
            None,
        )
        for vid in ("VEH-T1", "VEH-T2"):
            auth_patchy = json.loads(
                lambda_mod.telemetry_handler(
                    {
                        "requestContext": {"http": {"method": "POST"}},
                        "headers": {"X-Telemetry-Ingest-Token": "ingest-secret"},
                        "body": json.dumps(
                            _make_ping(vid, now_ms, speed=12.0, prev_speed=85.0, visibility=0.08)
                        ),
                    },
                    None,
                )["body"]
            )
        assert auth_patchy["segmentState"] == STATE_PATCHY_FOG
        assert auth_patchy["notificationEligible"] is True
        assert auth_patchy["telemetryTrustTier"] == TRUST_TIER_SIMULATOR


def test_input_validation_and_hazard_event_contract() -> None:
    """Reject malformed, non-finite, oversized, future-skewed payloads & tamper checks."""
    now_ms = int(time.time() * 1000)
    bad_payloads = [
        json.dumps({"vehicleId": "V1", "corridorId": "../bad", "lat": 28.0, "lon": 77.0, "speedKmph": 10, "prevSpeedKmph": 60, "visibilityScore": 0.1, "timestampMs": now_ms}),
        json.dumps({"vehicleId": "V1", "corridorId": "yamuna-expressway", "lat": True, "lon": 77.0, "speedKmph": 10, "prevSpeedKmph": 60, "visibilityScore": 0.1, "timestampMs": now_ms}),
        '{"vehicleId": "V1", "corridorId": "yamuna-expressway", "lat": NaN, "lon": 77.0, "speedKmph": 10, "prevSpeedKmph": 60, "visibilityScore": 0.1, "timestampMs": ' + str(now_ms) + "}",
        json.dumps({"vehicleId": "V1", "corridorId": "yamuna-expressway", "lat": 28.0, "lon": 77.0, "speedKmph": 500, "prevSpeedKmph": 60, "visibilityScore": 0.1, "timestampMs": now_ms}),
        json.dumps({"vehicleId": "V1", "corridorId": "yamuna-expressway", "lat": 28.0, "lon": 77.0, "speedKmph": 10, "prevSpeedKmph": 60, "visibilityScore": 0.1, "timestampMs": now_ms + 300_000}),
        "x" * 20_000,
    ]
    for raw in bad_payloads:
        resp = lambda_mod.telemetry_handler(
            {"requestContext": {"http": {"method": "POST"}}, "body": raw},
            None,
        )
        assert resp["statusCode"] == 400

    evt = build_hazard_event(
        corridor_id="yamuna-expressway",
        geohash="ttp0sb",
        km_marker=42.5,
        previous_state=STATE_PATCHY_FOG,
        new_state=STATE_PILEUP_RISK,
        consensus_score=0.83,
        active_vehicles=3,
        recommended_speed_kmph=25,
        state_version=12,
        transition_version=2,
        reset_generation=1,
        occurred_at_ms=now_ms,
        notification_eligible=True,
        telemetry_trust_tier=TRUST_TIER_SIMULATOR,
    )
    assert evt.eventId == "yamuna-expressway#ttp0sb#v12#g1#PILEUP_RISK"
    assert validate_hazard_event(evt, now_ms=now_ms) == (True, None)
    assert validate_hazard_event(evt, now_ms=evt.expiresAtMs + 1) == (False, "event_expired")
    tampered = evt.to_dict()
    tampered["eventId"] = "yamuna-expressway#ttp0sb#v99#g1#PILEUP_RISK"
    assert validate_hazard_event(tampered) == (False, "invalid_event_id")
    untrusted_evt = build_hazard_event(
        corridor_id="yamuna-expressway",
        geohash="ttp0sb",
        km_marker=42.5,
        previous_state=STATE_PATCHY_FOG,
        new_state=STATE_PILEUP_RISK,
        consensus_score=0.83,
        active_vehicles=3,
        recommended_speed_kmph=25,
        state_version=12,
        transition_version=2,
        reset_generation=1,
        occurred_at_ms=now_ms,
        notification_eligible=True,
        telemetry_trust_tier=TRUST_TIER_PUBLIC,
    )
    assert validate_hazard_event(untrusted_evt, now_ms=now_ms) == (
        False,
        "untrusted_notification_eligible",
    )


def test_partial_reset_failure_and_workflow_dispatch_recovery(monkeypatch) -> None:
    """Partial reset failure keeps resetInProgress=True & hides stale segments; retry recovers cleanly; pending SFN recovers on next ping."""
    fake_ddb, fake_sfn, tel_table, _seg, _tems, seg_items, _log, _exc = _install_mock_aws(
        monkeypatch
    )
    monkeypatch.setenv("RESET_AUTH_TOKEN", "op-token")
    now_ms = int(time.time() * 1000)

    with (
        patch.object(lambda_mod, "_get_dynamodb", return_value=fake_ddb),
        patch.object(lambda_mod, "_get_sfn_client", return_value=fake_sfn),
    ):
        # Escalate to PATCHY_FOG while SFN fails -> workflowDispatchPending=True
        fake_sfn.start_execution.side_effect = RuntimeError("transient-sfn-down")
        for vid in ("VEH-1", "VEH-2"):
            r = lambda_mod.telemetry_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "body": json.dumps(
                        _make_ping(vid, now_ms, speed=12.0, prev_speed=85.0, visibility=0.08)
                    ),
                },
                None,
            )
        r_body = json.loads(r["body"])
        assert r_body["workflowDispatchError"] == "Step Functions dispatch failed"
        orig_event_id = r_body["eventId"]

        # Next steady-state ping (same PATCHY_FOG) recovers pending SFN execution using original eventId!
        fake_sfn.start_execution.side_effect = lambda **kw: {
            "executionArn": "arn:aws:states:ap-south-1:123456789012:execution:FogEscalation:recovered"
        }
        rec_resp = lambda_mod.telemetry_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "body": json.dumps(
                    _make_ping("VEH-2", now_ms + 1000, speed=12.0, prev_speed=85.0, visibility=0.08)
                ),
            },
            None,
        )
        rec_body = json.loads(rec_resp["body"])
        assert rec_body["stepFunctionExecutionArn"].endswith(":recovered")
        dispatched_evt = json.loads(fake_sfn.start_execution.call_args.kwargs["input"])
        assert dispatched_evt["eventId"] == orig_event_id

        # Simulate partial failure during reset (batch_writer raises before deleting segment)
        orig_bw = tel_table.batch_writer.side_effect
        tel_table.batch_writer.side_effect = RuntimeError("ddb-batch-delete-boom")
        fail_reset = lambda_mod.reset_corridor_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "pathParameters": {"corridorId": "yamuna-expressway"},
                "headers": {"X-Reset-Token": "op-token"},
            },
            None,
        )
        assert fail_reset["statusCode"] == 500
        lc = seg_items[("CORRIDOR#yamuna-expressway", LIFECYCLE_SK)]
        assert lc["resetInProgress"] is True
        assert lc["resetPartialFailure"] is True
        assert lc["resetGeneration"] == 1

        # GET /state MUST hide stale gen=0 segments even though segment delete didn't finish!
        st = json.loads(
            lambda_mod.get_state_handler(
                {
                    "requestContext": {"http": {"method": "GET"}},
                    "pathParameters": {"corridorId": "yamuna-expressway"},
                },
                None,
            )["body"]
        )
        assert st["segments"] == []
        assert st["resetGeneration"] == 1

        # Retrying /reset after transient failure succeeds and clears resetInProgress=False
        tel_table.batch_writer.side_effect = orig_bw
        retry_reset = lambda_mod.reset_corridor_handler(
            {
                "requestContext": {"http": {"method": "POST"}},
                "pathParameters": {"corridorId": "yamuna-expressway"},
                "headers": {"X-Reset-Token": "op-token"},
            },
            None,
        )
        assert retry_reset["statusCode"] == 200
        lc_after = seg_items[("CORRIDOR#yamuna-expressway", LIFECYCLE_SK)]
        assert lc_after["resetInProgress"] is False
        assert lc_after["resetPartialFailure"] is False
        assert lc_after["resetGeneration"] == 2


def test_public_telemetry_cannot_suppress_or_invalidate_trusted_domain(monkeypatch) -> None:
    """Public demo state changes must never suppress trusted transitions or clear trustedOrigin."""
    fake_ddb, fake_sfn, _tel, _seg, _tems, seg_items, _log, _exc = _install_mock_aws(
        monkeypatch
    )
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
    monkeypatch.setenv("TELEMETRY_INGEST_TOKEN", "ingest-secret")
    now_ms = int(time.time() * 1000)

    with (
        patch.object(lambda_mod, "_get_dynamodb", return_value=fake_ddb),
        patch.object(lambda_mod, "_get_sfn_client", return_value=fake_sfn),
    ):
        # 1. Public telemetry puts segment into PATCHY_FOG (trustedState remains CLEAR)
        for vid in ("PUB-1", "PUB-2"):
            pub_resp = json.loads(
                lambda_mod.telemetry_handler(
                    {
                        "requestContext": {"http": {"method": "POST"}},
                        "body": json.dumps(
                            _make_ping(vid, now_ms, speed=12.0, prev_speed=85.0, visibility=0.08)
                        ),
                    },
                    None,
                )["body"]
            )
        assert pub_resp["segmentState"] == STATE_PATCHY_FOG
        assert pub_resp["notificationEligible"] is False

        # 2. One trusted ping escalates overall display to PILEUP_RISK (3 mixed cars) -> NOT eligible
        t1 = json.loads(
            lambda_mod.telemetry_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "headers": {"X-Telemetry-Ingest-Token": "ingest-secret"},
                    "body": json.dumps(
                        _make_ping("TRUST-1", now_ms + 10, speed=10.0, prev_speed=90.0, visibility=0.05)
                    ),
                },
                None,
            )["body"]
        )
        assert t1["segmentState"] == STATE_PILEUP_RISK
        assert t1["notificationEligible"] is False

        # 3. Second trusted ping reaches 2 trusted vehicles -> MUST emit trusted PATCHY_FOG notification event
        t2 = json.loads(
            lambda_mod.telemetry_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "headers": {"X-Telemetry-Ingest-Token": "ingest-secret"},
                    "body": json.dumps(
                        _make_ping("TRUST-2", now_ms + 20, speed=10.0, prev_speed=90.0, visibility=0.05)
                    ),
                },
                None,
            )["body"]
        )
        assert t2["notificationEligible"] is True
        assert t2["eventId"] is not None
        assert t2["eventId"].endswith("#PATCHY_FOG")
        trusted_event_id = t2["eventId"]

        # 4. Subsequent public demo ping CANNOT overwrite trustedState, trustedEventId, or trustedOrigin
        pub3 = json.loads(
            lambda_mod.telemetry_handler(
                {
                    "requestContext": {"http": {"method": "POST"}},
                    "body": json.dumps(
                        _make_ping("PUB-3", now_ms + 30, speed=90.0, prev_speed=90.0, visibility=0.95)
                    ),
                },
                None,
            )["body"]
        )
        assert pub3["notificationEligible"] is False
        seg_key = next(k for k in seg_items if k[1].startswith("GH#"))
        seg = seg_items[seg_key]
        assert seg["trustedOrigin"] is True
        assert seg["trustedState"] == STATE_PATCHY_FOG
        assert seg["trustedEventId"] == trusted_event_id


def test_trusted_simulator_scenarios_and_loopback_guard(monkeypatch) -> None:
    """Trusted simulator uses loopback guard and drives suppression/patchy/pileup/reset end-to-end."""
    from backend.local_dev.trusted_simulator import (
        assert_safe_target_url,
        run_trusted_scenario,
    )

    with patch.dict("os.environ", {"TELEMETRY_INGEST_TOKEN": "sim-secret", "RESET_AUTH_TOKEN": "rst-secret", "NOTIFICATIONS_ENABLED": "true"}):
        corridor_id = "yamuna-expressway"
        store.reset(corridor_id)
        store.reset_generations.pop(corridor_id, None)
        client = TestClient(app)

        # Remote non-loopback target rejected by default
        try:
            assert_safe_target_url("https://api.example.com")
            raise AssertionError("Expected ValueError for non-loopback URL")
        except ValueError:
            pass

        def _client_post(url: str, body: dict, headers: dict):
            path = url.split(":8000", 1)[1]
            r = client.post(path, json=body, headers=headers)
            return r.status_code, r.json()

        sup = run_trusted_scenario(
            "suppression", ingest_token="sim-secret", post_fn=_client_post
        )
        assert sup[-1]["response"]["falsePositiveSuppressed"] is True
        assert sup[-1]["response"]["notificationEligible"] is False

        run_trusted_scenario("reset", reset_token="rst-secret", post_fn=_client_post)

        patchy = run_trusted_scenario(
            "patchy", ingest_token="sim-secret", post_fn=_client_post
        )
        assert patchy[-1]["response"]["segmentState"] == STATE_PATCHY_FOG
        assert patchy[-1]["response"]["notificationEligible"] is True
        assert patchy[-1]["response"]["telemetryTrustTier"] == TRUST_TIER_SIMULATOR

        pileup = run_trusted_scenario(
            "pileup", ingest_token="sim-secret", post_fn=_client_post
        )
        assert pileup[-1]["response"]["segmentState"] == STATE_PILEUP_RISK
        # First ping of pileup (3rd vehicle after 2 patchy vehicles) escalates -> eligible=True;
        # final ping remains PILEUP_RISK (steady state) -> eligible=False
        assert any(p["response"]["notificationEligible"] is True for p in pileup)
        assert pileup[-1]["response"]["notificationEligible"] is False

