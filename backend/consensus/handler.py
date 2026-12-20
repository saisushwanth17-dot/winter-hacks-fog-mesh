"""AWS Lambda handlers for /telemetry, /corridor/{corridorId}/state, and /corridor/{corridorId}/reset."""

from __future__ import annotations

import base64
import binascii
import hmac
import json
import logging
import os
import re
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
        LIFECYCLE_SK,
        LIFECYCLE_SK_PREFIX,
        MAX_TELEMETRY_BODY_BYTES,
        NOTIFICATION_ELIGIBLE_STATES,
        STATE_CLEAR,
        STATE_SEVERITY_RANK,
        TRUST_TIER_PUBLIC,
        TRUST_TIER_SIMULATOR,
        TTL_SEC,
    )
    from backend.shared.models import (
        CorridorSegment,
        CorridorStateResponse,
        GeoPoint,
        HazardEvent,
        ResetCorridorResponse,
        TelemetryRequest,
        TelemetryResponse,
        build_hazard_event,
        is_notification_eligible_transition,
        validate_corridor_id,
        validate_hazard_event,
        validate_telemetry_timestamp,
    )
except ImportError:  # Flat AWS Lambda package layout
    from decay import evaluate_segment_consensus
    from geohash import decode_center, encode, estimate_km_marker
    from shared.constants import (
        CORRIDOR_NAMES,
        DEFAULT_SEGMENT_TABLE,
        DEFAULT_TELEMETRY_TABLE,
        LIFECYCLE_SK,
        LIFECYCLE_SK_PREFIX,
        MAX_TELEMETRY_BODY_BYTES,
        NOTIFICATION_ELIGIBLE_STATES,
        STATE_CLEAR,
        STATE_SEVERITY_RANK,
        TRUST_TIER_PUBLIC,
        TRUST_TIER_SIMULATOR,
        TTL_SEC,
    )
    from shared.models import (
        CorridorSegment,
        CorridorStateResponse,
        GeoPoint,
        HazardEvent,
        ResetCorridorResponse,
        TelemetryRequest,
        TelemetryResponse,
        build_hazard_event,
        is_notification_eligible_transition,
        validate_corridor_id,
        validate_hazard_event,
        validate_telemetry_timestamp,
    )

logger = logging.getLogger(__name__)
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(_handler)
logger.setLevel(logging.INFO)

MAX_STATE_WRITE_RETRIES: Final[int] = 2

CORS_HEADERS: Final[dict[str, str]] = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": (
        "Content-Type,Authorization,X-Amz-Date,X-Api-Key,X-Amz-Security-Token,"
        "X-Reset-Token,X-Telemetry-Ingest-Token"
    ),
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


_dynamodb_resource: Any = None
_sfn_client: Any = None
_ssm_client: Any = None
_secret_cache: dict[str, tuple[str, float]] = {}
_SECRET_CACHE_TTL_SEC: Final[float] = 300.0


def _is_conditional_check_failed(exc: Exception) -> bool:
    response = getattr(exc, "response", None)
    if isinstance(response, dict):
        code = response.get("Error", {}).get("Code")
        if code in {"ConditionalCheckFailedException", "TransactionCanceledException"}:
            return True
    return type(exc).__name__ in {
        "ConditionalCheckFailedException",
        "TransactionCanceledException",
    }


def _get_ssm_client() -> Any:
    global _ssm_client
    if _ssm_client is None:
        import boto3

        _ssm_client = boto3.client("ssm")
    return _ssm_client


def _resolve_secret(direct_env: str, ssm_param_env: str) -> str:
    """Resolve secret from SSM Parameter Store (cached 5m) or direct env fallback."""
    param_name = os.environ.get(ssm_param_env, "").strip()
    if param_name:
        now = time.monotonic()
        cached = _secret_cache.get(param_name)
        if cached is not None and cached[1] > now:
            return cached[0]
        try:
            resp = _get_ssm_client().get_parameter(
                Name=param_name, WithDecryption=True
            )
            val = str(resp.get("Parameter", {}).get("Value", "")).strip()
            if val:
                _secret_cache[param_name] = (val, now + _SECRET_CACHE_TTL_SEC)
                return val
        except Exception:
            logger.warning("Failed to retrieve SSM secret parameter %s", param_name)
            return ""
    return os.environ.get(direct_env, "").strip()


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


def _is_execution_already_exists(exc: Exception) -> bool:
    response = getattr(exc, "response", None)
    if isinstance(response, dict):
        if response.get("Error", {}).get("Code") == "ExecutionAlreadyExists":
            return True
    return type(exc).__name__ == "ExecutionAlreadyExists"


def _json_response(
    status_code: int,
    payload: dict[str, Any],
    request_origin: str = "",
) -> dict[str, Any]:
    headers = dict(CORS_HEADERS)
    allowed_origin = os.environ.get("ALLOWED_CORS_ORIGIN", "").strip()
    allow_localhost = (
        os.environ.get("ALLOW_LOCALHOST_CORS", "false").strip().lower() == "true"
    )
    if allowed_origin:
        if (
            allow_localhost
            and request_origin in {"http://localhost:5173", "http://127.0.0.1:5173"}
        ):
            headers["Access-Control-Allow-Origin"] = request_origin
        else:
            headers["Access-Control-Allow-Origin"] = allowed_origin
    return {
        "statusCode": status_code,
        "headers": headers,
        "body": json.dumps(payload, ensure_ascii=False),
    }


def _extract_header(event: dict[str, Any], header_name: str) -> str:
    headers = event.get("headers") or {}
    if not isinstance(headers, dict):
        return ""
    target = header_name.lower()
    for k, v in headers.items():
        if str(k).lower() == target and v is not None:
            return str(v).strip()
    return ""


def _verify_secret_token(provided: str, expected: str) -> bool:
    if not provided or not expected:
        return False
    return hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8"))


def _is_notifications_enabled() -> bool:
    return os.environ.get("NOTIFICATIONS_ENABLED", "false").strip().lower() == "true"


def _is_local_mock_auth_enabled() -> bool:
    return os.environ.get("LOCAL_DEV_MOCK_AUTH", "false").strip().lower() == "true"


def _is_telemetry_ingest_trusted(event: dict[str, Any]) -> bool:
    """Verify server-side ingest token for trusted simulator isolation."""
    expected = _resolve_secret(
        "TELEMETRY_INGEST_TOKEN", "TELEMETRY_INGEST_TOKEN_PARAMETER"
    )
    if not expected:
        return False
    provided = _extract_header(event, "X-Telemetry-Ingest-Token")
    return _verify_secret_token(provided, expected)


def _authorize_reset_request(event: dict[str, Any]) -> Optional[tuple[int, dict[str, Any]]]:
    """Fail-closed authorization check for administrative corridor reset."""
    expected = _resolve_secret("RESET_AUTH_TOKEN", "RESET_AUTH_TOKEN_PARAMETER")
    provided = _extract_header(event, "X-Reset-Token")
    if not provided:
        auth_header = _extract_header(event, "Authorization")
        if auth_header.lower().startswith("bearer "):
            provided = auth_header[7:].strip()

    if not expected:
        if _is_local_mock_auth_enabled():
            return None
        return 403, {"error": "Reset endpoint is disabled until RESET_AUTH_TOKEN is configured."}

    if not provided:
        return 401, {"error": "Unauthorized: missing reset authorization token."}

    if not _verify_secret_token(provided, expected):
        return 403, {"error": "Forbidden: invalid reset authorization token."}

    return None


def _serialize_ddb_attr(value: Any) -> dict[str, Any]:
    if value is None:
        return {"NULL": True}
    if isinstance(value, bool):
        return {"BOOL": value}
    if isinstance(value, (int, float, Decimal)):
        return {"N": str(value)}
    if isinstance(value, str):
        return {"S": value}
    if isinstance(value, dict):
        return {"M": {k: _serialize_ddb_attr(v) for k, v in value.items()}}
    if isinstance(value, list):
        return {"L": [_serialize_ddb_attr(v) for v in value]}
    return {"S": str(value)}


def _serialize_ddb_map(mapping: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {k: _serialize_ddb_attr(v) for k, v in mapping.items()}


def _transact_commit_segment(
    ddb: Any,
    segment_table: Any,
    *,
    pk_segment: str,
    sk_segment: str,
    item: dict[str, Any],
    seg_condition: str,
    seg_expr_values: Optional[dict[str, Any]],
    current_gen: int,
) -> None:
    """Commit segment state atomically with a ConditionCheck on META#LIFECYCLE."""
    ddb_client = getattr(getattr(ddb, "meta", None), "client", None)
    table_name = getattr(segment_table, "name", DEFAULT_SEGMENT_TABLE)

    if current_gen == 0:
        lifecycle_cond = (
            "attribute_not_exists(PK) OR "
            "(resetGeneration = :lcGen AND (attribute_not_exists(resetInProgress) OR resetInProgress = :lcFalse))"
        )
    else:
        lifecycle_cond = (
            "attribute_exists(PK) AND resetGeneration = :lcGen AND "
            "(attribute_not_exists(resetInProgress) OR resetInProgress = :lcFalse)"
        )
    lifecycle_vals = _to_ddb_value({":lcGen": current_gen, ":lcFalse": False})

    if ddb_client is not None and hasattr(ddb_client, "transact_write_items"):
        put_entry: dict[str, Any] = {
            "TableName": table_name,
            "Item": _serialize_ddb_map(_to_ddb_value(item)),
            "ConditionExpression": seg_condition,
        }
        if seg_expr_values:
            put_entry["ExpressionAttributeValues"] = _serialize_ddb_map(seg_expr_values)

        ddb_client.transact_write_items(
            TransactItems=[
                {
                    "ConditionCheck": {
                        "TableName": table_name,
                        "Key": _serialize_ddb_map(
                            {"PK": pk_segment, "SK": LIFECYCLE_SK}
                        ),
                        "ConditionExpression": lifecycle_cond,
                        "ExpressionAttributeValues": _serialize_ddb_map(
                            lifecycle_vals
                        ),
                    }
                },
                {"Put": put_entry},
            ]
        )
        return

    # Fallback for test doubles that mock only Table.put_item without meta.client
    put_kwargs: dict[str, Any] = {
        "Item": _to_ddb_value(item),
        "ConditionExpression": seg_condition,
    }
    if seg_expr_values:
        put_kwargs["ExpressionAttributeValues"] = seg_expr_values
    segment_table.put_item(**put_kwargs)


def _sanitize_execution_name(raw: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]", "-", raw)
    return cleaned[:80]


def _read_lifecycle(segment_table: Any, corridor_id: str) -> tuple[int, bool]:
    resp = segment_table.get_item(
        Key={"PK": f"CORRIDOR#{corridor_id}", "SK": LIFECYCLE_SK}
    )
    item = resp.get("Item")
    if not item:
        return 0, False
    parsed = _from_ddb_item(item)
    return int(parsed.get("resetGeneration", 0)), bool(parsed.get("resetInProgress", False))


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
        encoded = json.dumps(raw_body, ensure_ascii=False).encode("utf-8")
        if len(encoded) > MAX_TELEMETRY_BODY_BYTES:
            raise ValueError(f"Request body exceeds {MAX_TELEMETRY_BODY_BYTES} bytes.")
        return raw_body
    if not isinstance(raw_body, str):
        raise ValueError("Request body must be a JSON object.")
    if len(raw_body.encode("utf-8")) > MAX_TELEMETRY_BODY_BYTES:
        raise ValueError(f"Request body exceeds {MAX_TELEMETRY_BODY_BYTES} bytes.")
    if event.get("isBase64Encoded"):
        try:
            raw_body = base64.b64decode(raw_body, validate=True).decode("utf-8")
        except (binascii.Error, UnicodeDecodeError) as exc:
            raise ValueError("Invalid base64 request body.") from exc
        if len(raw_body.encode("utf-8")) > MAX_TELEMETRY_BODY_BYTES:
            raise ValueError(f"Request body exceeds {MAX_TELEMETRY_BODY_BYTES} bytes.")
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
    """Handle POST /telemetry with authoritative state versioning & trust-domain isolation."""
    req_origin = _extract_header(event, "Origin")
    if _extract_method(event) == "OPTIONS":
        return _json_response(200, {"ok": True}, req_origin)

    start_ns = time.perf_counter_ns()
    now_ms = int(time.time() * 1000)
    try:
        body = _parse_body(event)
        req = TelemetryRequest.from_dict(body)
        validate_telemetry_timestamp(req.timestampMs, now_ms)
    except (ValueError, json.JSONDecodeError) as exc:
        return _json_response(400, {"error": str(exc)}, req_origin)

    try:
        from boto3.dynamodb.conditions import Key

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

        pk_segment = f"CORRIDOR#{req.corridorId}"
        sk_segment = f"GH#{geohash}"

        initial_gen, reset_in_progress = _read_lifecycle(segment_table, req.corridorId)
        if reset_in_progress:
            latency_ms = max(1, int((time.perf_counter_ns() - start_ns) // 1_000_000))
            _emit_log(
                {
                    "event": "telemetry_skipped_reset_in_progress",
                    "corridorId": req.corridorId,
                    "geohash": geohash,
                    "resetGeneration": initial_gen,
                }
            )
            return _json_response(
                200,
                TelemetryResponse(
                    accepted=False,
                    geohash=geohash,
                    corridorId=req.corridorId,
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
                    resetGeneration=initial_gen,
                    eventId=None,
                    notificationEligible=False,
                ).to_dict(),
                req_origin,
            )

        pk_telemetry = f"CORRIDOR#{req.corridorId}#GH#{geohash}"
        sk_telemetry = f"TS#{req.timestampMs}#VEH#{req.vehicleId}"
        expires_at = int(now_ms // 1000) + TTL_SEC
        request_trust_tier = (
            TRUST_TIER_SIMULATOR
            if _is_telemetry_ingest_trusted(event)
            else TRUST_TIER_PUBLIC
        )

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
                    "resetGeneration": initial_gen,
                    "telemetryTrustTier": request_trust_tier,
                    "expiresAt": expires_at,
                }
            )
        )

        committed = False
        stale_write_skipped = False
        consensus = None
        previous_state = STATE_CLEAR
        state_changed = False
        trusted_state_changed = False
        next_state_ver = 1
        next_trans_ver = 0
        next_trusted_state_ver = 0
        next_trusted_trans_ver = 0
        current_gen = initial_gen
        last_exec_arn: Optional[str] = None
        last_event_id: Optional[str] = None
        public_hazard_event: Optional[HazardEvent] = None
        trusted_hazard_event: Optional[HazardEvent] = None
        pending_recovery_event: Optional[dict[str, Any]] = None
        pending_trusted_recovery_event: Optional[dict[str, Any]] = None
        notification_eligible = False
        trusted_origin = False
        trusted_state = STATE_CLEAR
        trusted_last_event_id: Optional[str] = None
        notifications_enabled = _is_notifications_enabled()

        for attempt in range(MAX_STATE_WRITE_RETRIES + 1):
            attempt_now_ms = int(time.time() * 1000)
            current_gen, reset_in_progress = _read_lifecycle(
                segment_table, req.corridorId
            )
            if reset_in_progress or current_gen != initial_gen:
                stale_write_skipped = True
                break

            existing_seg_resp = segment_table.get_item(
                Key={"PK": pk_segment, "SK": sk_segment}
            )
            raw_existing = existing_seg_resp.get("Item")
            existing_seg = _from_ddb_item(raw_existing) if raw_existing else None

            # Treat any leftover segment from an older resetGeneration as cleared/superseded
            seg_is_current_gen = bool(
                existing_seg is not None
                and int(existing_seg.get("resetGeneration", 0)) == current_gen
            )

            recent_events = _query_all(telemetry_table, Key("PK").eq(pk_telemetry))
            active_gen_events = [
                ev
                for ev in recent_events
                if int(ev.get("resetGeneration", 0)) == current_gen
            ]
            consensus = evaluate_segment_consensus(
                active_gen_events, now_ms=attempt_now_ms
            )

            # Isolated trusted-simulator consensus (completely immune to PUBLIC_DEMO telemetry)
            trusted_events = [
                ev
                for ev in active_gen_events
                if ev.get("telemetryTrustTier") == TRUST_TIER_SIMULATOR
            ]
            trusted_consensus = evaluate_segment_consensus(
                trusted_events, now_ms=attempt_now_ms
            )

            previous_state = (
                str(existing_seg.get("state", STATE_CLEAR))
                if seg_is_current_gen
                else STATE_CLEAR
            )
            last_exec_arn = (
                existing_seg.get("lastExecutionArn") if seg_is_current_gen else None
            )
            last_event_id = (
                existing_seg.get("lastEventId") if seg_is_current_gen else None
            )
            has_state_ver = bool(
                seg_is_current_gen and existing_seg and "stateVersion" in existing_seg
            )
            existing_state_ver = (
                int(existing_seg.get("stateVersion", 0)) if seg_is_current_gen else 0
            )
            existing_trans_ver = (
                int(existing_seg.get("transitionVersion", 0))
                if seg_is_current_gen
                else 0
            )
            existing_trans_state_ver = (
                int(existing_seg.get("transitionStateVersion", existing_state_ver))
                if seg_is_current_gen
                else 0
            )
            existing_last_hazard = (
                existing_seg.get("lastHazardEvent") if seg_is_current_gen else None
            )
            existing_dispatch_pending = (
                bool(existing_seg.get("workflowDispatchPending", False))
                if seg_is_current_gen
                else False
            )

            prev_trusted_state = (
                str(
                    existing_seg.get(
                        "trustedState",
                        previous_state
                        if existing_seg.get("trustedOrigin") is True
                        else STATE_CLEAR,
                    )
                )
                if seg_is_current_gen and existing_seg is not None
                else STATE_CLEAR
            )
            existing_trusted_state_ver = (
                int(
                    existing_seg.get(
                        "trustedStateVersion",
                        existing_state_ver
                        if existing_seg.get("trustedOrigin") is True
                        else 0,
                    )
                )
                if seg_is_current_gen and existing_seg is not None
                else 0
            )
            existing_trusted_trans_ver = (
                int(
                    existing_seg.get(
                        "trustedTransitionVersion",
                        existing_trans_ver
                        if existing_seg.get("trustedOrigin") is True
                        else 0,
                    )
                )
                if seg_is_current_gen and existing_seg is not None
                else 0
            )
            existing_trusted_event_id = (
                existing_seg.get("trustedEventId")
                if seg_is_current_gen and existing_seg is not None
                else None
            )
            existing_trusted_hazard = (
                existing_seg.get("trustedHazardEvent")
                if seg_is_current_gen and existing_seg is not None
                else None
            )
            existing_trusted_exec_arn = (
                existing_seg.get("trustedLastExecutionArn")
                if seg_is_current_gen and existing_seg is not None
                else None
            )
            existing_trusted_dispatch_pending = (
                bool(existing_seg.get("trustedWorkflowDispatchPending", False))
                if seg_is_current_gen and existing_seg is not None
                else False
            )

            state_changed = consensus.segmentState != previous_state
            next_state_ver = (
                1 if (existing_seg is None or not seg_is_current_gen) else (existing_state_ver + 1)
            )
            next_trans_ver = (
                (existing_trans_ver + 1) if state_changed else existing_trans_ver
            )
            next_trans_state_ver = (
                next_state_ver if state_changed else existing_trans_state_ver
            )

            # Evaluate isolated trusted transition domain strictly for TRUSTED_SIMULATOR pings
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
            pending_recovery_event = None
            pending_trusted_recovery_event = None
            notification_eligible = False

            event_id_to_store = last_event_id
            last_hazard_to_store = existing_last_hazard
            trusted_event_id_to_store = existing_trusted_event_id
            trusted_hazard_to_store = existing_trusted_hazard
            trusted_origin = trusted_state in NOTIFICATION_ELIGIBLE_STATES

            if trusted_state_changed:
                eligible_trusted_transition = is_notification_eligible_transition(
                    prev_trusted_state, trusted_consensus.segmentState
                )
                notification_eligible = bool(
                    notifications_enabled and eligible_trusted_transition
                )
                # Preserve exact v{next_state_ver} when trusted & display versions match cleanly
                trusted_evt_state_ver = (
                    next_state_ver
                    if (
                        state_changed
                        and trusted_consensus.segmentState == consensus.segmentState
                        and existing_trusted_state_ver == existing_state_ver
                    )
                    else next_trusted_state_ver
                )
                if (
                    state_changed
                    and trusted_consensus.segmentState == consensus.segmentState
                    and existing_trusted_state_ver == existing_state_ver
                ):
                    next_trusted_state_ver = next_state_ver

                trusted_hazard_event = build_hazard_event(
                    corridor_id=req.corridorId,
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
                    occurred_at_ms=attempt_now_ms,
                    notification_eligible=notification_eligible,
                    telemetry_trust_tier=TRUST_TIER_SIMULATOR,
                )
                trusted_event_id_to_store = trusted_hazard_event.eventId
                trusted_hazard_to_store = trusted_hazard_event.to_dict()
                if state_changed and trusted_consensus.segmentState == consensus.segmentState:
                    event_id_to_store = trusted_hazard_event.eventId
                    last_hazard_to_store = trusted_hazard_to_store

            if state_changed and trusted_hazard_event is None:
                public_hazard_event = build_hazard_event(
                    corridor_id=req.corridorId,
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
                    occurred_at_ms=attempt_now_ms,
                    notification_eligible=False,
                    telemetry_trust_tier=TRUST_TIER_PUBLIC,
                )
                event_id_to_store = public_hazard_event.eventId
                last_hazard_to_store = public_hazard_event.to_dict()
            elif not state_changed:
                if (
                    existing_dispatch_pending
                    and isinstance(existing_last_hazard, dict)
                    and int(existing_last_hazard.get("expiresAtMs", 0)) >= attempt_now_ms
                    and int(existing_last_hazard.get("resetGeneration", -1)) == current_gen
                ):
                    pending_recovery_event = dict(existing_last_hazard)

            if (
                not trusted_state_changed
                and request_trust_tier == TRUST_TIER_SIMULATOR
                and existing_trusted_dispatch_pending
                and isinstance(existing_trusted_hazard, dict)
                and int(existing_trusted_hazard.get("expiresAtMs", 0)) >= attempt_now_ms
                and int(existing_trusted_hazard.get("resetGeneration", -1)) == current_gen
            ):
                pending_trusted_recovery_event = dict(existing_trusted_hazard)

            seg_item: dict[str, Any] = {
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
                "lastUpdatedMs": attempt_now_ms,
                "lastExecutionArn": last_exec_arn,
                "stateVersion": next_state_ver,
                "transitionVersion": next_trans_ver,
                "transitionStateVersion": next_trans_state_ver,
                "resetGeneration": current_gen,
                "lastEventId": event_id_to_store,
                "lastHazardEvent": last_hazard_to_store,
                "trustedState": trusted_state,
                "trustedStateVersion": next_trusted_state_ver,
                "trustedTransitionVersion": next_trusted_trans_ver,
                "trustedEventId": trusted_event_id_to_store,
                "trustedHazardEvent": trusted_hazard_to_store,
                "trustedOrigin": trusted_origin,
                "trustedLastExecutionArn": existing_trusted_exec_arn,
                "trustedWorkflowDispatchPending": (
                    False if trusted_state_changed else existing_trusted_dispatch_pending
                ),
                "workflowDispatchPending": (
                    False if state_changed else existing_dispatch_pending
                ),
            }

            seg_expr_values: Optional[dict[str, Any]] = None
            if existing_seg is None:
                seg_cond = "attribute_not_exists(PK)"
            elif not seg_is_current_gen:
                seg_cond = "attribute_exists(PK) AND resetGeneration = :oldGen"
                seg_expr_values = _to_ddb_value(
                    {":oldGen": int(existing_seg.get("resetGeneration", 0))}
                )
            elif has_state_ver:
                seg_cond = (
                    "attribute_exists(PK) AND stateVersion = :expectedVer "
                    "AND (attribute_not_exists(resetGeneration) OR resetGeneration = :expectedGen)"
                )
                seg_expr_values = _to_ddb_value(
                    {
                        ":expectedVer": existing_state_ver,
                        ":expectedGen": current_gen,
                    }
                )
            else:
                seg_cond = "attribute_exists(PK) AND attribute_not_exists(stateVersion)"

            try:
                _transact_commit_segment(
                    ddb,
                    segment_table,
                    pk_segment=pk_segment,
                    sk_segment=sk_segment,
                    item=seg_item,
                    seg_condition=seg_cond,
                    seg_expr_values=seg_expr_values,
                    current_gen=current_gen,
                )
                committed = True
                now_ms = attempt_now_ms
                last_event_id = event_id_to_store
                trusted_last_event_id = trusted_event_id_to_store
                break
            except Exception as exc:
                if not _is_conditional_check_failed(exc):
                    raise
                if attempt >= MAX_STATE_WRITE_RETRIES:
                    stale_write_skipped = True
                    state_changed = False
                    trusted_state_changed = False
                    public_hazard_event = None
                    trusted_hazard_event = None
                    pending_recovery_event = None
                    pending_trusted_recovery_event = None
                    notification_eligible = False
                    _emit_log(
                        {
                            "event": "stale_segment_write_skipped",
                            "corridorId": req.corridorId,
                            "geohash": geohash,
                            "timestampMs": attempt_now_ms,
                            "attempts": attempt + 1,
                        }
                    )

        if consensus is None:
            recent_events = _query_all(telemetry_table, Key("PK").eq(pk_telemetry))
            active_gen_events = [
                ev
                for ev in recent_events
                if int(ev.get("resetGeneration", 0)) == current_gen
            ]
            consensus = evaluate_segment_consensus(active_gen_events, now_ms=now_ms)

        execution_arn: Optional[str] = None
        workflow_dispatch_error: Optional[str] = None
        state_machine_arn = os.environ.get("STATE_MACHINE_ARN", "").strip()

        def _dispatch_workflow_event(
            event_dict: dict[str, Any],
            *,
            is_trusted_domain: bool,
        ) -> tuple[Optional[str], Optional[str]]:
            try:
                domain_tag = "tr" if is_trusted_domain else "pb"
                exec_name = _sanitize_execution_name(
                    f"zv-{domain_tag}-{req.corridorId[:12]}-{geohash}-v{int(event_dict['stateVersion'])}-g{current_gen}"
                )
                try:
                    sfn_resp = _get_sfn_client().start_execution(
                        stateMachineArn=state_machine_arn,
                        name=exec_name,
                        input=json.dumps(event_dict),
                    )
                    arn = sfn_resp.get("executionArn")
                except Exception as sfn_exc:
                    if _is_execution_already_exists(sfn_exc):
                        arn = f"already-exists:{exec_name}"
                    else:
                        raise

                if arn:
                    try:
                        if is_trusted_domain:
                            upd_expr = (
                                "SET trustedLastExecutionArn = :arn, "
                                "trustedWorkflowDispatchPending = :false"
                            )
                        else:
                            upd_expr = (
                                "SET lastExecutionArn = :arn, "
                                "workflowDispatchPending = :false"
                            )
                        segment_table.update_item(
                            Key={"PK": pk_segment, "SK": sk_segment},
                            UpdateExpression=upd_expr,
                            ConditionExpression=(
                                "stateVersion = :ver AND resetGeneration = :gen"
                            ),
                            ExpressionAttributeValues=_to_ddb_value(
                                {
                                    ":arn": arn,
                                    ":false": False,
                                    ":ver": next_state_ver,
                                    ":gen": current_gen,
                                }
                            ),
                        )
                    except Exception as upd_exc:
                        if not _is_conditional_check_failed(upd_exc):
                            logger.warning(
                                "Non-fatal failure updating workflow execution metadata"
                            )
                return arn, None
            except Exception:
                _emit_log(
                    {
                        "event": "workflow_dispatch_failed",
                        "corridorId": req.corridorId,
                        "geohash": geohash,
                        "eventId": event_dict.get("eventId"),
                        "stateVersion": event_dict.get("stateVersion"),
                        "resetGeneration": current_gen,
                        "trustedDomain": is_trusted_domain,
                    }
                )
                try:
                    pending_field = (
                        "trustedWorkflowDispatchPending"
                        if is_trusted_domain
                        else "workflowDispatchPending"
                    )
                    segment_table.update_item(
                        Key={"PK": pk_segment, "SK": sk_segment},
                        UpdateExpression=f"SET {pending_field} = :true",
                        ConditionExpression=(
                            "stateVersion = :ver AND resetGeneration = :gen"
                        ),
                        ExpressionAttributeValues=_to_ddb_value(
                            {
                                ":true": True,
                                ":ver": next_state_ver,
                                ":gen": current_gen,
                            }
                        ),
                    )
                except Exception:
                    pass
                return None, "Step Functions dispatch failed"

        primary_event = trusted_hazard_event or public_hazard_event
        if committed and state_machine_arn:
            # 1. Dispatch trusted hazard transition or pending trusted recovery
            if trusted_hazard_event is not None:
                valid_tr, tr_reason = validate_hazard_event(trusted_hazard_event, now_ms=now_ms)
                if not valid_tr:
                    workflow_dispatch_error = f"Invalid hazard event: {tr_reason}"
                    _emit_log(
                        {
                            "event": "hazard_event_validation_failed",
                            "corridorId": req.corridorId,
                            "geohash": geohash,
                            "reason": tr_reason,
                        }
                    )
                else:
                    execution_arn, workflow_dispatch_error = _dispatch_workflow_event(
                        trusted_hazard_event.to_step_function_payload().to_dict(),
                        is_trusted_domain=True,
                    )
            elif pending_trusted_recovery_event is not None:
                valid_trec, _ = validate_hazard_event(pending_trusted_recovery_event, now_ms=now_ms)
                if valid_trec:
                    execution_arn, workflow_dispatch_error = _dispatch_workflow_event(
                        dict(pending_trusted_recovery_event),
                        is_trusted_domain=True,
                    )

            # 2. Dispatch public display workflow transition or pending display recovery if distinct
            if public_hazard_event is not None:
                valid_pb, pb_reason = validate_hazard_event(public_hazard_event, now_ms=now_ms)
                if not valid_pb:
                    workflow_dispatch_error = workflow_dispatch_error or f"Invalid hazard event: {pb_reason}"
                else:
                    pb_arn, pb_err = _dispatch_workflow_event(
                        public_hazard_event.to_step_function_payload().to_dict(),
                        is_trusted_domain=False,
                    )
                    execution_arn = execution_arn or pb_arn
                    workflow_dispatch_error = workflow_dispatch_error or pb_err
            elif pending_recovery_event is not None and trusted_hazard_event is None:
                valid_rec, _ = validate_hazard_event(pending_recovery_event, now_ms=now_ms)
                if valid_rec:
                    pb_arn, pb_err = _dispatch_workflow_event(
                        dict(pending_recovery_event),
                        is_trusted_domain=False,
                    )
                    execution_arn = execution_arn or pb_arn
                    workflow_dispatch_error = workflow_dispatch_error or pb_err

        latency_ms = max(1, int((time.perf_counter_ns() - start_ns) // 1_000_000))
        response_event_id = (
            trusted_hazard_event.eventId
            if (committed and trusted_hazard_event is not None)
            else (
                public_hazard_event.eventId
                if (committed and public_hazard_event is not None)
                else None
            )
        )
        effective_state_changed = bool(committed and (state_changed or trusted_state_changed))
        effective_prev_state = (
            prev_trusted_state
            if (trusted_hazard_event is not None and not state_changed)
            else previous_state
        )
        response = TelemetryResponse(
            accepted=committed,
            geohash=geohash,
            corridorId=req.corridorId,
            segmentState=consensus.segmentState,
            previousState=effective_prev_state,
            stateChanged=effective_state_changed,
            consensusScore=consensus.consensusScore,
            activeVehiclesInSegment=consensus.activeVehiclesInSegment,
            falsePositiveSuppressed=consensus.falsePositiveSuppressed,
            suppressionReason=(
                "Concurrent update or reset superseded write"
                if stale_write_skipped
                else consensus.suppressionReason
            ),
            recommendedSpeedKmph=consensus.recommendedSpeedKmph,
            stepFunctionExecutionArn=execution_arn,
            processingLatencyMs=latency_ms,
            stateVersion=next_state_ver if committed else 0,
            transitionVersion=(
                next_trusted_trans_ver
                if (committed and trusted_hazard_event is not None)
                else (next_trans_ver if committed else 0)
            ),
            resetGeneration=current_gen,
            eventId=response_event_id,
            notificationEligible=bool(committed and notification_eligible),
            workflowDispatchError=workflow_dispatch_error,
            telemetryTrustTier=request_trust_tier,
        )

        _emit_log(
            {
                "event": "telemetry_processed",
                "corridorId": req.corridorId,
                "geohash": geohash,
                "segmentState": consensus.segmentState,
                "trustedState": trusted_state,
                "previousState": effective_prev_state,
                "committed": committed,
                "stateVersion": next_state_ver if committed else 0,
                "transitionVersion": next_trans_ver if committed else 0,
                "trustedTransitionVersion": next_trusted_trans_ver if committed else 0,
                "resetGeneration": current_gen,
                "eventId": response_event_id,
                "notificationEligible": bool(committed and notification_eligible),
                "consensusScore": consensus.consensusScore,
                "activeVehicles": consensus.activeVehiclesInSegment,
                "falsePositiveSuppressed": consensus.falsePositiveSuppressed,
                "stateChanged": effective_state_changed,
                "staleWriteSkipped": stale_write_skipped,
                "workflowDispatchError": workflow_dispatch_error,
                "latencyMs": latency_ms,
            }
        )
        return _json_response(200, response.to_dict(), req_origin)
    except Exception:
        logger.exception("Failed to process telemetry")
        return _json_response(500, {"error": "Internal server error"}, req_origin)


def get_state_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Handle GET /corridor/{corridorId}/state."""
    req_origin = _extract_header(event, "Origin")
    if _extract_method(event) == "OPTIONS":
        return _json_response(200, {"ok": True}, req_origin)

    try:
        corridor_id = validate_corridor_id(_extract_corridor_id(event))
    except ValueError as exc:
        return _json_response(400, {"error": str(exc)}, req_origin)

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
        reset_generation = 0

        for item in items:
            if str(item.get("SK", "")) == LIFECYCLE_SK:
                reset_generation = int(item.get("resetGeneration", 0))
                break

        for item in items:
            sk = str(item.get("SK", ""))
            if sk.startswith(LIFECYCLE_SK_PREFIX):
                continue
            if int(item.get("resetGeneration", 0)) < reset_generation:
                continue

            state = str(item.get("state", STATE_CLEAR))
            rank = STATE_SEVERITY_RANK.get(state, 0)
            if rank > highest_rank:
                highest_rank = rank
                overall_status = state

            segments.append(
                CorridorSegment(
                    geohash=str(item.get("geohash") or sk.replace("GH#", "")),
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
                    stateVersion=int(item.get("stateVersion", 1)),
                    transitionVersion=int(item.get("transitionVersion", 0)),
                    resetGeneration=int(item.get("resetGeneration", reset_generation)),
                    lastEventId=item.get("lastEventId"),
                    trustedOrigin=bool(item.get("trustedOrigin", False)),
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
            resetGeneration=reset_generation,
        )
        return _json_response(200, resp.to_dict(), req_origin)
    except Exception:
        logger.exception("Failed to fetch corridor state")
        return _json_response(500, {"error": "Internal server error"}, req_origin)


def reset_corridor_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Handle POST /corridor/{corridorId}/reset with fail-closed auth & resetGeneration."""
    req_origin = _extract_header(event, "Origin")
    if _extract_method(event) == "OPTIONS":
        return _json_response(200, {"ok": True}, req_origin)

    auth_err = _authorize_reset_request(event)
    if auth_err is not None:
        status_code, payload = auth_err
        return _json_response(status_code, payload, req_origin)

    try:
        corridor_id = validate_corridor_id(_extract_corridor_id(event))
    except ValueError as exc:
        return _json_response(400, {"error": str(exc)}, req_origin)

    if corridor_id not in _get_allowed_reset_corridors():
        _emit_log(
            {
                "event": "reset_corridor_forbidden",
                "corridorId": corridor_id,
            }
        )
        return _json_response(
            403, {"error": f"Reset is not permitted for corridor '{corridor_id}'."}, req_origin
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

        now_ms = int(time.time() * 1000)
        pk_segment = f"CORRIDOR#{corridor_id}"
        meta_resp = segment_table.update_item(
            Key={"PK": pk_segment, "SK": LIFECYCLE_SK},
            UpdateExpression=(
                "SET resetGeneration = if_not_exists(resetGeneration, :zero) + :one, "
                "resetInProgress = :true, lastResetStartedAtMs = :now, corridorId = :cid"
            ),
            ExpressionAttributeValues=_to_ddb_value(
                {
                    ":zero": 0,
                    ":one": 1,
                    ":true": True,
                    ":now": now_ms,
                    ":cid": corridor_id,
                }
            ),
            ReturnValues="ALL_NEW",
        )
        attrs = _from_ddb_item(meta_resp.get("Attributes") or {})
        new_generation = int(attrs.get("resetGeneration", 1))

        deleted_telemetry = 0
        deleted_segments = 0
        try:
            all_items = _query_all(segment_table, Key("PK").eq(pk_segment))
            seg_items = [
                it
                for it in all_items
                if not str(it.get("SK", "")).startswith(LIFECYCLE_SK_PREFIX)
            ]

            with telemetry_table.batch_writer() as tel_batch:
                for seg in seg_items:
                    gh = str(seg.get("geohash") or str(seg["SK"]).replace("GH#", ""))
                    pk_tel = f"CORRIDOR#{corridor_id}#GH#{gh}"
                    tel_items = _query_all(telemetry_table, Key("PK").eq(pk_tel))
                    for tel in tel_items:
                        tel_batch.delete_item(Key={"PK": tel["PK"], "SK": tel["SK"]})
                        deleted_telemetry += 1

            with segment_table.batch_writer() as seg_batch:
                for seg in seg_items:
                    seg_batch.delete_item(Key={"PK": seg["PK"], "SK": seg["SK"]})
                    deleted_segments += 1
        except Exception:
            try:
                segment_table.update_item(
                    Key={"PK": pk_segment, "SK": LIFECYCLE_SK},
                    UpdateExpression=(
                        "SET resetInProgress = :true, resetPartialFailure = :true, "
                        "lastResetError = :err"
                    ),
                    ConditionExpression="resetGeneration = :gen",
                    ExpressionAttributeValues=_to_ddb_value(
                        {
                            ":true": True,
                            ":err": "Incomplete reset deletion; retry reset.",
                            ":gen": new_generation,
                        }
                    ),
                )
            except Exception:
                logger.warning("Failed to record partial reset failure")
            raise

        try:
            segment_table.update_item(
                Key={"PK": pk_segment, "SK": LIFECYCLE_SK},
                UpdateExpression=(
                    "SET resetInProgress = :false, resetPartialFailure = :false, "
                    "lastResetCompletedAtMs = :done"
                ),
                ConditionExpression="resetGeneration = :gen",
                ExpressionAttributeValues=_to_ddb_value(
                    {
                        ":false": False,
                        ":done": int(time.time() * 1000),
                        ":gen": new_generation,
                    }
                ),
            )
        except Exception as fin_exc:
            if not _is_conditional_check_failed(fin_exc):
                logger.warning("Failed to clear resetInProgress flag")

        resp = ResetCorridorResponse(
            reset=True,
            corridorId=corridor_id,
            deletedTelemetryCount=deleted_telemetry,
            deletedSegmentCount=deleted_segments,
            resetGeneration=new_generation,
        )
        _emit_log(
            {
                "event": "corridor_reset",
                "corridorId": corridor_id,
                "resetGeneration": new_generation,
                "deletedTelemetryCount": deleted_telemetry,
                "deletedSegmentCount": deleted_segments,
            }
        )
        return _json_response(200, resp.to_dict(), req_origin)
    except Exception:
        logger.exception("Failed to reset corridor")
        return _json_response(500, {"error": "Internal server error"}, req_origin)


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, Any]:
    """Unified HTTP API v2 / REST API v1 Lambda router."""
    method = _extract_method(event)
    if method == "OPTIONS":
        return _json_response(200, {"ok": True}, _extract_header(event, "Origin"))

    path = _extract_path(event).rstrip("/")
    if method == "POST" and path.endswith("/telemetry"):
        return telemetry_handler(event, context)
    if method == "GET" and path.endswith("/state"):
        return get_state_handler(event, context)
    if method == "POST" and path.endswith("/reset"):
        return reset_corridor_handler(event, context)

    return _json_response(404, {"error": f"Route not found: {method} {path}"}, _extract_header(event, "Origin"))
