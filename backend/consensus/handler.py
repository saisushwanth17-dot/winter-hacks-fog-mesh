"""AWS Lambda handlers for /telemetry, /corridor/{corridorId}/state, and /corridor/{corridorId}/reset."""

from __future__ import annotations

import base64
import json
import logging
import os
import time
from decimal import Decimal
from typing import Any, Final, Optional

try:
    from backend.consensus.decay import evaluate_segment_consensus
    from backend.consensus.geohash import decode_center, encode, estimate_km_marker
    from backend.shared.constants import (
        CORRIDOR_NAMES,
        DEFAULT_SEGMENT_TABLE,
        DEFAULT_TELEMETRY_TABLE,
        STATE_CLEAR,
        STATE_SEVERITY_RANK,
        TTL_SEC,
    )
    from backend.shared.models import (
        CorridorSegment,
        CorridorStateResponse,
        GeoPoint,
        ResetCorridorResponse,
        StepFunctionPayload,
        TelemetryRequest,
        TelemetryResponse,
    )
except ImportError:  # Flat AWS Lambda package layout
    from decay import evaluate_segment_consensus
    from geohash import decode_center, encode, estimate_km_marker
    from shared.constants import (
        CORRIDOR_NAMES,
        DEFAULT_SEGMENT_TABLE,
        DEFAULT_TELEMETRY_TABLE,
        STATE_CLEAR,
        STATE_SEVERITY_RANK,
        TTL_SEC,
    )
    from shared.models import (
        CorridorSegment,
        CorridorStateResponse,
        GeoPoint,
        ResetCorridorResponse,
        StepFunctionPayload,
        TelemetryRequest,
        TelemetryResponse,
    )

logger = logging.getLogger(__name__)
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(_handler)
logger.setLevel(logging.INFO)

CORS_HEADERS: Final[dict[str, str]] = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Amz-Date,X-Api-Key,X-Amz-Security-Token",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
}

DEFAULT_ALLOWED_RESET_CORRIDORS: Final[frozenset[str]] = frozenset(
    {
        "yamuna-expressway",
        "agra-lucknow",
        "agra-lucknow-expressway",
        "nh-44",
    }
)


def _get_allowed_reset_corridors() -> frozenset[str]:
    raw = os.environ.get("ALLOWED_RESET_CORRIDORS", "").strip()
    if not raw:
        return DEFAULT_ALLOWED_RESET_CORRIDORS
    parsed = frozenset(c.strip() for c in raw.split(",") if c.strip())
    return parsed or DEFAULT_ALLOWED_RESET_CORRIDORS


def _is_conditional_check_failed(exc: Exception) -> bool:
    response = getattr(exc, "response", None)
    if isinstance(response, dict):
        code = response.get("Error", {}).get("Code")
        if code == "ConditionalCheckFailedException":
            return True
    return type(exc).__name__ == "ConditionalCheckFailedException"

_dynamodb_resource: Any = None
_sfn_client: Any = None


def _get_dynamodb() -> Any:
    global _dynamodb_resource
    if _dynamodb_resource is None:
        import boto3

        _dynamodb_resource = boto3.resource("dynamodb")
    return _dynamodb_resource


def _get_sfn_client() -> Any:
    global _sfn_client
    if _sfn_client is None:
        import boto3

        _sfn_client = boto3.client("stepfunctions")
    return _sfn_client


def _to_ddb_value(val: Any) -> Any:
    if isinstance(val, float):
        return Decimal(str(val))
    if isinstance(val, dict):
        return {k: _to_ddb_value(v) for k, v in val.items()}
    if isinstance(val, list):
        return [_to_ddb_value(v) for v in val]
    return val


def _from_ddb_item(item: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in item.items():
        if isinstance(v, Decimal):
            out[k] = int(v) if v == int(v) else float(v)
        else:
            out[k] = v
    return out


def _json_response(status_code: int, payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "statusCode": status_code,
        "headers": dict(CORS_HEADERS),
        "body": json.dumps(payload, ensure_ascii=False),
    }


def _emit_log(payload: dict[str, Any]) -> None:
    logger.info(json.dumps(payload, ensure_ascii=False))


def _extract_method(event: dict[str, Any]) -> str:
    http_ctx = event.get("requestContext", {}).get("http", {})
    method = http_ctx.get("method") or event.get("httpMethod") or "GET"
    return str(method).upper()


def _extract_path(event: dict[str, Any]) -> str:
    return str(event.get("rawPath") or event.get("path") or "")


def _extract_corridor_id(event: dict[str, Any]) -> str:
    path_params = event.get("pathParameters") or {}
    if path_params.get("corridorId"):
        return str(path_params["corridorId"]).strip()

    path = _extract_path(event).strip("/")
    parts = path.split("/")
    # Expected: corridor/{corridorId}/state or corridor/{corridorId}/reset
    if len(parts) >= 3 and parts[0] == "corridor":
        return parts[1].strip()
    raise ValueError("Missing corridorId path parameter.")


def _parse_body(event: dict[str, Any]) -> dict[str, Any]:
    raw_body = event.get("body")
    if raw_body is None:
        raise ValueError("Request body is required.")
    if isinstance(raw_body, dict):
        return raw_body
    if not isinstance(raw_body, str):
        raise ValueError("Request body must be a JSON object.")
    if event.get("isBase64Encoded"):
        raw_body = base64.b64decode(raw_body).decode("utf-8")
    if not raw_body.strip():
        raise ValueError("Request body cannot be empty.")
    parsed = json.loads(raw_body)
    if not isinstance(parsed, dict):
        raise ValueError("JSON payload must be an object.")
    return parsed


def _query_all(table: Any, key_condition_expr: Any) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    kwargs: dict[str, Any] = {"KeyConditionExpression": key_condition_expr}
    while True:
        resp = table.query(**kwargs)
        items.extend(_from_ddb_item(it) for it in resp.get("Items", []))
        last_key = resp.get("LastEvaluatedKey")
        if not last_key:
            break
        kwargs["ExclusiveStartKey"] = last_key
    return items


def telemetry_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Handle POST /telemetry."""
    if _extract_method(event) == "OPTIONS":
        return _json_response(200, {"ok": True})

    start_ns = time.perf_counter_ns()
    try:
        body = _parse_body(event)
        req = TelemetryRequest.from_dict(body)
    except (ValueError, json.JSONDecodeError) as exc:
        return _json_response(400, {"error": str(exc)})

    try:
        from boto3.dynamodb.conditions import Key

        now_ms = int(time.time() * 1000)
        geohash = encode(req.lat, req.lon)
        center = decode_center(geohash)
        km_marker = estimate_km_marker(center["lat"], center["lon"], req.corridorId)

        ddb = _get_dynamodb()
        telemetry_table = ddb.Table(
            os.environ.get("TELEMETRY_TABLE_NAME", DEFAULT_TELEMETRY_TABLE)
        )
        segment_table = ddb.Table(
            os.environ.get("SEGMENT_TABLE_NAME", DEFAULT_SEGMENT_TABLE)
        )

        pk_telemetry = f"CORRIDOR#{req.corridorId}#GH#{geohash}"
        sk_telemetry = f"TS#{req.timestampMs}#VEH#{req.vehicleId}"
        expires_at = int(now_ms // 1000) + TTL_SEC

        telemetry_table.put_item(
            Item=_to_ddb_value(
                {
                    "PK": pk_telemetry,
                    "SK": sk_telemetry,
                    "vehicleId": req.vehicleId,
                    "corridorId": req.corridorId,
                    "geohash": geohash,
                    "lat": req.lat,
                    "lon": req.lon,
                    "speedKmph": req.speedKmph,
                    "prevSpeedKmph": req.prevSpeedKmph,
                    "visibilityScore": req.visibilityScore,
                    "timestampMs": req.timestampMs,
                    "expiresAt": expires_at,
                }
            )
        )

        recent_events = _query_all(telemetry_table, Key("PK").eq(pk_telemetry))
        consensus = evaluate_segment_consensus(recent_events, now_ms=now_ms)

        pk_segment = f"CORRIDOR#{req.corridorId}"
        sk_segment = f"GH#{geohash}"
        existing_seg_resp = segment_table.get_item(
            Key={"PK": pk_segment, "SK": sk_segment}
        )
        existing_seg = existing_seg_resp.get("Item")
        previous_state = (
            str(existing_seg.get("state", STATE_CLEAR)) if existing_seg else STATE_CLEAR
        )
        last_exec_arn: Optional[str] = (
            existing_seg.get("lastExecutionArn") if existing_seg else None
        )
        state_changed = consensus.segmentState != previous_state

        execution_arn: Optional[str] = None
        state_machine_arn = os.environ.get("STATE_MACHINE_ARN", "").strip()
        if state_changed and state_machine_arn:
            sfn_payload = StepFunctionPayload(
                corridorId=req.corridorId,
                geohash=geohash,
                previousState=previous_state,
                newState=consensus.segmentState,
                consensusScore=consensus.consensusScore,
                activeVehicles=consensus.activeVehiclesInSegment,
                recommendedSpeedKmph=consensus.recommendedSpeedKmph,
                timestampMs=now_ms,
            )
            sfn_resp = _get_sfn_client().start_execution(
                stateMachineArn=state_machine_arn,
                input=json.dumps(sfn_payload.to_dict()),
            )
            execution_arn = sfn_resp.get("executionArn")
            last_exec_arn = execution_arn

        stale_write_skipped = False
        try:
            segment_table.put_item(
                Item=_to_ddb_value(
                    {
                        "PK": pk_segment,
                        "SK": sk_segment,
                        "corridorId": req.corridorId,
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
                ),
                ConditionExpression="attribute_not_exists(lastUpdatedMs) OR lastUpdatedMs <= :ts",
                ExpressionAttributeValues={":ts": _to_ddb_value(now_ms)},
            )
        except Exception as exc:
            if not _is_conditional_check_failed(exc):
                raise
            stale_write_skipped = True
            _emit_log(
                {
                    "event": "stale_segment_write_skipped",
                    "corridorId": req.corridorId,
                    "geohash": geohash,
                    "timestampMs": now_ms,
                }
            )

        latency_ms = max(1, int((time.perf_counter_ns() - start_ns) // 1_000_000))
        response = TelemetryResponse(
            accepted=True,
            geohash=geohash,
            corridorId=req.corridorId,
            segmentState=consensus.segmentState,
            previousState=previous_state,
            stateChanged=state_changed and not stale_write_skipped,
            consensusScore=consensus.consensusScore,
            activeVehiclesInSegment=consensus.activeVehiclesInSegment,
            falsePositiveSuppressed=consensus.falsePositiveSuppressed,
            suppressionReason=consensus.suppressionReason,
            recommendedSpeedKmph=consensus.recommendedSpeedKmph,
            stepFunctionExecutionArn=execution_arn,
            processingLatencyMs=latency_ms,
        )

        _emit_log(
            {
                "event": "telemetry_processed",
                "corridorId": req.corridorId,
                "geohash": geohash,
                "segmentState": consensus.segmentState,
                "consensusScore": consensus.consensusScore,
                "activeVehicles": consensus.activeVehiclesInSegment,
                "falsePositiveSuppressed": consensus.falsePositiveSuppressed,
                "stateChanged": state_changed,
                "staleWriteSkipped": stale_write_skipped,
                "latencyMs": latency_ms,
            }
        )
        return _json_response(200, response.to_dict())
    except Exception:
        logger.exception("Failed to process telemetry")
        return _json_response(500, {"error": "Internal server error"})


def get_state_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Handle GET /corridor/{corridorId}/state."""
    if _extract_method(event) == "OPTIONS":
        return _json_response(200, {"ok": True})

    try:
        corridor_id = _extract_corridor_id(event)
    except ValueError as exc:
        return _json_response(400, {"error": str(exc)})

    try:
        from boto3.dynamodb.conditions import Key

        ddb = _get_dynamodb()
        segment_table = ddb.Table(
            os.environ.get("SEGMENT_TABLE_NAME", DEFAULT_SEGMENT_TABLE)
        )
        items = _query_all(segment_table, Key("PK").eq(f"CORRIDOR#{corridor_id}"))

        segments: list[CorridorSegment] = []
        overall_status = STATE_CLEAR
        highest_rank = 0

        for item in items:
            state = str(item.get("state", STATE_CLEAR))
            rank = STATE_SEVERITY_RANK.get(state, 0)
            if rank > highest_rank:
                highest_rank = rank
                overall_status = state

            segments.append(
                CorridorSegment(
                    geohash=str(item.get("geohash") or str(item["SK"]).replace("GH#", "")),
                    kmMarker=float(item.get("kmMarker", 0.0)),
                    center=GeoPoint(
                        lat=float(item.get("centerLat", 0.0)),
                        lon=float(item.get("centerLon", 0.0)),
                    ),
                    state=state,
                    consensusScore=float(item.get("consensusScore", 0.0)),
                    activeVehicleCount=int(item.get("activeVehicleCount", 0)),
                    avgSpeedKmph=float(item.get("avgSpeedKmph", 0.0)),
                    recommendedSpeedKmph=int(item.get("recommendedSpeedKmph", 90)),
                    lastUpdatedMs=int(item.get("lastUpdatedMs", 0)),
                    lastExecutionArn=item.get("lastExecutionArn"),
                )
            )

        segments.sort(key=lambda s: (s.kmMarker, s.geohash))
        now_ms = int(time.time() * 1000)
        corridor_name = CORRIDOR_NAMES.get(
            corridor_id, f"{corridor_id.replace('-', ' ').title()} Corridor"
        )

        resp = CorridorStateResponse(
            corridorId=corridor_id,
            corridorName=corridor_name,
            generatedAtMs=now_ms,
            overallStatus=overall_status,
            segments=segments,
        )
        return _json_response(200, resp.to_dict())
    except Exception:
        logger.exception("Failed to fetch corridor state")
        return _json_response(500, {"error": "Internal server error"})


def reset_corridor_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Handle POST /corridor/{corridorId}/reset."""
    if _extract_method(event) == "OPTIONS":
        return _json_response(200, {"ok": True})

    try:
        corridor_id = _extract_corridor_id(event)
    except ValueError as exc:
        return _json_response(400, {"error": str(exc)})

    if corridor_id not in _get_allowed_reset_corridors():
        _emit_log(
            {
                "event": "reset_corridor_forbidden",
                "corridorId": corridor_id,
            }
        )
        return _json_response(
            403, {"error": f"Reset is not permitted for corridor '{corridor_id}'."}
        )

    try:
        from boto3.dynamodb.conditions import Key

        ddb = _get_dynamodb()
        telemetry_table = ddb.Table(
            os.environ.get("TELEMETRY_TABLE_NAME", DEFAULT_TELEMETRY_TABLE)
        )
        segment_table = ddb.Table(
            os.environ.get("SEGMENT_TABLE_NAME", DEFAULT_SEGMENT_TABLE)
        )

        pk_segment = f"CORRIDOR#{corridor_id}"
        seg_items = _query_all(segment_table, Key("PK").eq(pk_segment))

        deleted_telemetry = 0
        with telemetry_table.batch_writer() as tel_batch:
            for seg in seg_items:
                gh = str(seg.get("geohash") or str(seg["SK"]).replace("GH#", ""))
                pk_tel = f"CORRIDOR#{corridor_id}#GH#{gh}"
                tel_items = _query_all(telemetry_table, Key("PK").eq(pk_tel))
                for tel in tel_items:
                    tel_batch.delete_item(Key={"PK": tel["PK"], "SK": tel["SK"]})
                    deleted_telemetry += 1

        deleted_segments = 0
        with segment_table.batch_writer() as seg_batch:
            for seg in seg_items:
                seg_batch.delete_item(Key={"PK": seg["PK"], "SK": seg["SK"]})
                deleted_segments += 1

        resp = ResetCorridorResponse(
            reset=True,
            corridorId=corridor_id,
            deletedTelemetryCount=deleted_telemetry,
            deletedSegmentCount=deleted_segments,
        )
        _emit_log(
            {
                "event": "corridor_reset",
                "corridorId": corridor_id,
                "deletedTelemetryCount": deleted_telemetry,
                "deletedSegmentCount": deleted_segments,
            }
        )
        return _json_response(200, resp.to_dict())
    except Exception:
        logger.exception("Failed to reset corridor")
        return _json_response(500, {"error": "Internal server error"})


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Unified HTTP API v2 / REST API v1 Lambda router."""
    method = _extract_method(event)
    if method == "OPTIONS":
        return _json_response(200, {"ok": True})

    path = _extract_path(event).rstrip("/")
    if method == "POST" and path.endswith("/telemetry"):
        return telemetry_handler(event, context)
    if method == "GET" and path.endswith("/state"):
        return get_state_handler(event, context)
    if method == "POST" and path.endswith("/reset"):
        return reset_corridor_handler(event, context)

    return _json_response(404, {"error": f"Route not found: {method} {path}"})
