"""AWS Lambda handler for POST /voice/alert (HTTP API v2 & REST API v1)."""

from __future__ import annotations

import base64
import json
import logging
import math
from typing import Any, Final

try:
    from .polly_service import synthesize_voice_alert
    from .templates import VALID_LANGUAGES, VALID_STATES
except ImportError:  # AWS Lambda flat CodeUri layout
    from polly_service import synthesize_voice_alert
    from templates import VALID_LANGUAGES, VALID_STATES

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
    "corridorId",
    "geohash",
    "state",
    "language",
    "distanceMeters",
    "recommendedSpeedKmph",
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


def _validate_payload(payload: dict[str, Any]) -> tuple[str, str, str, str, float, float]:
    missing = [field for field in REQUIRED_FIELDS if field not in payload]
    if missing:
        raise ValueError(f"Missing required fields: {', '.join(missing)}")

    corridor_id = payload["corridorId"]
    geohash = payload["geohash"]
    state = payload["state"]
    language = payload["language"]
    distance_meters = payload["distanceMeters"]
    recommended_speed = payload["recommendedSpeedKmph"]

    if not isinstance(corridor_id, str) or not corridor_id.strip():
        raise ValueError("corridorId must be a non-empty string.")
    if not isinstance(geohash, str) or not geohash.strip():
        raise ValueError("geohash must be a non-empty string.")
    if not isinstance(state, str) or state not in VALID_STATES:
        raise ValueError(
            f"state must be one of: {', '.join(sorted(VALID_STATES))}."
        )
    if not isinstance(language, str) or language not in VALID_LANGUAGES:
        raise ValueError(
            f"language must be one of: {', '.join(sorted(VALID_LANGUAGES))}."
        )

    if (
        isinstance(distance_meters, bool)
        or not isinstance(distance_meters, (int, float))
        or not math.isfinite(distance_meters)
        or distance_meters < 0
    ):
        raise ValueError("distanceMeters must be a finite number >= 0.")

    if (
        isinstance(recommended_speed, bool)
        or not isinstance(recommended_speed, (int, float))
        or not math.isfinite(recommended_speed)
        or recommended_speed <= 0
        or recommended_speed > 250
    ):
        raise ValueError("recommendedSpeedKmph must be a finite number between 1 and 250.")

    return (
        corridor_id.strip(),
        geohash.strip(),
        state,
        language,
        float(distance_meters),
        float(recommended_speed),
    )


def lambda_handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """Handle POST /voice/alert from API Gateway HTTP API (v2) or REST API (v1)."""
    request_id = getattr(context, "aws_request_id", None) or event.get(
        "requestContext", {}
    ).get("requestId")

    if not isinstance(event, dict):
        return _json_response(400, {"error": "Invalid event format."})

    if _extract_method(event) == "OPTIONS":
        return _json_response(200, {"ok": True})

    try:
        payload = _parse_body(event)
        corridor_id, geohash, state, language, distance_meters, speed_kmph = (
            _validate_payload(payload)
        )
    except ValueError as exc:
        _emit_log(
            {
                "service": "voice-alert",
                "event": "validation_error",
                "requestId": request_id,
                "statusCode": 400,
                "error": str(exc),
            }
        )
        return _json_response(400, {"error": str(exc)})

    try:
        result = synthesize_voice_alert(
            corridor_id=corridor_id,
            geohash=geohash,
            state=state,
            language=language,
            distance_meters=distance_meters,
            recommended_speed_kmph=speed_kmph,
        )
    except Exception as exc:
        logger.exception("Voice alert synthesis failed for requestId=%s", request_id)
        _emit_log(
            {
                "service": "voice-alert",
                "event": "synthesis_error",
                "requestId": request_id,
                "corridorId": corridor_id,
                "geohash": geohash,
                "state": state,
                "language": language,
                "statusCode": 500,
                "errorType": type(exc).__name__,
            }
        )
        return _json_response(500, {"error": "Failed to synthesize voice alert."})

    _emit_log(
        {
            "service": "voice-alert",
            "event": "voice_alert_synthesized",
            "requestId": request_id,
            "corridorId": corridor_id,
            "geohash": geohash,
            "state": state,
            "language": result["language"],
            "voiceId": result["voiceId"],
            "cached": result["cached"],
            "latencyMs": result["latencyMs"],
            "statusCode": 200,
        }
    )
    return _json_response(200, result)
