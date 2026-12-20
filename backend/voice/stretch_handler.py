"""AWS Lambda handler for POST /corridor/{corridorId}/brief (Phase 2 Stretch Agent)."""

from __future__ import annotations

import base64
import json
import logging
import math
from typing import Any, Final

try:
    from .stretch_agent import (
        VALID_LANGUAGES,
        VALID_STATES,
        generate_corridor_brief,
    )
except ImportError:  # AWS Lambda flat CodeUri layout
    from stretch_agent import (
        VALID_LANGUAGES,
        VALID_STATES,
        generate_corridor_brief,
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
    "Access-Control-Allow-Methods": "POST,OPTIONS",
}

REQUIRED_FIELDS: Final[tuple[str, ...]] = (
    "geohash",
    "kmMarker",
    "state",
    "consensusScore",
    "activeVehicles",
)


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
    method = http_ctx.get("method") or event.get("httpMethod") or "POST"
    return str(method).upper()


def _parse_body(event: dict[str, Any]) -> dict[str, Any]:
    raw_body = event.get("body")
    if raw_body is None:
        raise ValueError("Request body is required.")

    if isinstance(raw_body, dict):
        return raw_body

    if not isinstance(raw_body, str):
        raise ValueError("Request body must be a JSON object.")

    if event.get("isBase64Encoded"):
        try:
            raw_body = base64.b64decode(raw_body).decode("utf-8")
        except Exception as exc:
            raise ValueError("Invalid base64-encoded request body.") from exc

    if not raw_body.strip():
        raise ValueError("Request body cannot be empty.")

    try:
        parsed = json.loads(raw_body)
    except json.JSONDecodeError as exc:
        raise ValueError("Malformed JSON in request body.") from exc

    if not isinstance(parsed, dict):
        raise ValueError("JSON payload must be an object.")

    return parsed


def _validate_request(
    event: dict[str, Any], payload: dict[str, Any]
) -> tuple[str, str, float, str, float, int, str, float | None]:
    path_params = event.get("pathParameters") or {}
    path_corridor = path_params.get("corridorId")
    body_corridor = payload.get("corridorId")

    if path_corridor and body_corridor and str(path_corridor).strip() != str(body_corridor).strip():
        raise ValueError("corridorId in path and body must match.")

    corridor_id = path_corridor or body_corridor
    if not isinstance(corridor_id, str) or not corridor_id.strip():
        raise ValueError("corridorId is required in pathParameters or body.")

    missing = [field for field in REQUIRED_FIELDS if field not in payload]
    if missing:
        raise ValueError(f"Missing required fields: {', '.join(missing)}")

    geohash = payload["geohash"]
    km_marker = payload["kmMarker"]
    state = payload["state"]
    consensus_score = payload["consensusScore"]
    active_vehicles = payload["activeVehicles"]
    language = payload.get("language", "en-IN")
    visibility_score = payload.get("visibilityScore")

    if not isinstance(geohash, str) or not geohash.strip():
        raise ValueError("geohash must be a non-empty string.")
    if not isinstance(state, str) or state not in VALID_STATES:
        raise ValueError(f"state must be one of: {', '.join(sorted(VALID_STATES))}.")
    if not isinstance(language, str) or language not in VALID_LANGUAGES:
        raise ValueError(
            f"language must be one of: {', '.join(sorted(VALID_LANGUAGES))}."
        )

    if (
        isinstance(km_marker, bool)
        or not isinstance(km_marker, (int, float))
        or not math.isfinite(km_marker)
        or km_marker < 0
        or km_marker > 500
    ):
        raise ValueError("kmMarker must be a finite number between 0 and 500.")

    if (
        isinstance(consensus_score, bool)
        or not isinstance(consensus_score, (int, float))
        or not math.isfinite(consensus_score)
        or consensus_score < 0.0
        or consensus_score > 1.0
    ):
        raise ValueError("consensusScore must be a finite number between 0.0 and 1.0.")

    if isinstance(active_vehicles, bool) or not isinstance(active_vehicles, int) or active_vehicles < 0:
        raise ValueError("activeVehicles must be a non-negative integer.")

    vis_val: float | None = None
    if visibility_score is not None:
        if (
            isinstance(visibility_score, bool)
            or not isinstance(visibility_score, (int, float))
            or not math.isfinite(visibility_score)
            or visibility_score < 0.0
            or visibility_score > 1.0
        ):
            raise ValueError("visibilityScore must be a finite number between 0.0 and 1.0.")
        vis_val = float(visibility_score)

    return (
        corridor_id.strip(),
        geohash.strip(),
        float(km_marker),
        state,
        float(consensus_score),
        active_vehicles,
        language,
        vis_val,
    )


def lambda_handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """Handle POST /corridor/{corridorId}/brief for HTTP API (v2) and REST API (v1)."""
    request_id = getattr(context, "aws_request_id", None) or (
        event.get("requestContext", {}).get("requestId") if isinstance(event, dict) else None
    )

    if not isinstance(event, dict):
        return _json_response(400, {"error": "Invalid event format."})

    if _extract_method(event) == "OPTIONS":
        return _json_response(200, {"ok": True})

    try:
        payload = _parse_body(event)
        (
            corridor_id,
            geohash,
            km_marker,
            state,
            consensus_score,
            active_vehicles,
            language,
            visibility_score,
        ) = _validate_request(event, payload)
    except ValueError as exc:
        _emit_log(
            {
                "service": "corridor-brief-agent",
                "event": "validation_error",
                "requestId": request_id,
                "statusCode": 400,
                "error": str(exc),
            }
        )
        return _json_response(400, {"error": str(exc)})

    try:
        result = generate_corridor_brief(
            corridor_id=corridor_id,
            geohash=geohash,
            km_marker=km_marker,
            state=state,
            consensus_score=consensus_score,
            active_vehicles=active_vehicles,
            language=language,
            visibility_score=visibility_score,
        )
    except Exception as exc:
        logger.exception("Corridor brief generation failed for requestId=%s", request_id)
        _emit_log(
            {
                "service": "corridor-brief-agent",
                "event": "brief_error",
                "requestId": request_id,
                "corridorId": corridor_id,
                "geohash": geohash,
                "state": state,
                "statusCode": 500,
                "errorType": type(exc).__name__,
            }
        )
        return _json_response(500, {"error": "Failed to generate corridor safety brief."})

    _emit_log(
        {
            "service": "corridor-brief-agent",
            "event": "corridor_brief_generated",
            "requestId": request_id,
            "corridorId": corridor_id,
            "geohash": geohash,
            "kmMarker": km_marker,
            "state": state,
            "language": language,
            "modelId": result["modelId"],
            "latencyMs": result["latencyMs"],
            "statusCode": 200,
        }
    )
    return _json_response(200, result)
