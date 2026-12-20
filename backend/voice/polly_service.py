"""Amazon Polly synthesis service with Neural-to-Standard fallback and LRU caching."""

from __future__ import annotations

import base64
import hashlib
import logging
import os
import threading
import time
from collections import OrderedDict
from contextlib import closing
from typing import Any, Final
from xml.sax.saxutils import escape

import boto3
from botocore.exceptions import BotoCoreError, ClientError, NoCredentialsError, PartialCredentialsError

try:
    from .templates import VALID_LANGUAGES, VALID_STATES, render_voice_alert
except ImportError:  # AWS Lambda flat CodeUri layout
    from templates import VALID_LANGUAGES, VALID_STATES, render_voice_alert

logger = logging.getLogger(__name__)

PRIMARY_VOICE_ID: Final[str] = "Kajal"
PRIMARY_ENGINE: Final[str] = "neural"
FALLBACK_VOICE_ID: Final[str] = "Aditi"
FALLBACK_ENGINE: Final[str] = "standard"
MIME_TYPE: Final[str] = "audio/mpeg"
MAX_CACHE_SIZE: Final[int] = 256
NON_FALLBACK_ERROR_CODES: Final[frozenset[str]] = frozenset(
    {
        "AccessDenied",
        "AccessDeniedException",
        "ExpiredToken",
        "ExpiredTokenException",
        "InvalidClientTokenId",
        "InvalidSignatureException",
        "SignatureDoesNotMatch",
        "UnrecognizedClientException",
    }
)

# Valid 0.2s silent MPEG-1 Layer 3 (32kbps, 22.05kHz mono) MP3 clip for MOCK_POLLY=true.
MOCK_SILENT_MP3_BASE64: Final[str] = (
    "SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYyLjEyLjEwMQAAAAAAAAAAAAAA//NAxAAAAANIAAAAAExBTUUz"
    "LjEwMFVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEWwAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4x"
    "MDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "VVX/80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQMSkAAADSAAAAABVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAw"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "//NCxKMAAANIAAAAAFVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//NAxKQAAANIAAAAAFVVVVVVVVVV"
    "VVVVVVVVVVVVVVVMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVX/80LEowAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVMQU1FMy4xMDBV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/"
    "80DEpAAAA0gAAAAAVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/zQsSjAAADSAAAAABVVVVVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV"
    "VVVVVVVVVVVVVVVVVVVVVVVVVQ=="
)

_CacheKey = tuple[str, str, int, int, bool, str]
_voice_cache: OrderedDict[_CacheKey, dict[str, str]] = OrderedDict()
_cache_lock = threading.Lock()
_auth_cache: dict[str, Any] = {"ts": 0.0, "region": "", "ok": False, "reason": None}
_AUTH_CACHE_TTL_SEC: Final[float] = 30.0
_MAX_CUSTOM_TEXT_LEN: Final[int] = 480


def clear_voice_cache() -> None:
    """Clear the module-level Polly audio and auth status caches."""
    with _cache_lock:
        _voice_cache.clear()
        _auth_cache["ts"] = 0.0
        _auth_cache["region"] = ""
        _auth_cache["ok"] = False
        _auth_cache["reason"] = None


def _is_mock_enabled() -> bool:
    return os.getenv("MOCK_POLLY", "").strip().lower() in {"1", "true", "yes", "on"}


def get_polly_region() -> str:
    """Resolve AWS region for Polly, preferring AWS_REGION then AWS_DEFAULT_REGION."""
    return (
        os.getenv("AWS_REGION", "").strip()
        or os.getenv("AWS_DEFAULT_REGION", "").strip()
        or "ap-south-1"
    )


def has_aws_credentials() -> bool:
    """Return True if boto3 can resolve credentials from env/profile/role without leaking them."""
    try:
        creds = boto3.Session().get_credentials()
        return creds is not None and bool(creds.access_key)
    except Exception:
        return False


def verify_aws_auth(region: str | None = None, sts_client: Any | None = None) -> tuple[bool, str | None]:
    """Verify real AWS authentication via sts:GetCallerIdentity (cached 30s).

    Never returns credentials, access keys, or account identifiers.
    """
    target_region = region or get_polly_region()
    now = time.monotonic()
    with _cache_lock:
        if (
            sts_client is None
            and _auth_cache["region"] == target_region
            and (now - float(_auth_cache["ts"])) < _AUTH_CACHE_TTL_SEC
        ):
            return bool(_auth_cache["ok"]), _auth_cache["reason"]

    try:
        client = sts_client or boto3.client("sts", region_name=target_region)
        client.get_caller_identity()
        ok, reason = True, None
    except Exception as exc:
        _, reason, _ = classify_polly_error(exc)
        ok = False

    if sts_client is None:
        with _cache_lock:
            _auth_cache["ts"] = now
            _auth_cache["region"] = target_region
            _auth_cache["ok"] = ok
            _auth_cache["reason"] = reason
    return ok, reason


def get_polly_runtime_status(verify_auth: bool = False) -> dict[str, Any]:
    """Return safe, non-secret diagnostics describing real Amazon Polly readiness."""
    region = get_polly_region()
    base = {
        "provider": "Amazon Polly",
        "region": region,
        "voiceId": PRIMARY_VOICE_ID,
        "fallbackVoiceId": FALLBACK_VOICE_ID,
        "engine": PRIMARY_ENGINE,
        "languages": ["en-IN", "hi-IN"],
        "outputFormat": "mp3",
    }
    if _is_mock_enabled():
        return {
            **base,
            "mode": "mock",
            "authenticated": False,
            "credentialsConfigured": has_aws_credentials(),
            "reason": "mock_mode_enabled",
        }
    creds_ok = has_aws_credentials()
    if not creds_ok:
        return {
            **base,
            "mode": "unavailable",
            "authenticated": False,
            "credentialsConfigured": False,
            "reason": "aws_credentials_missing",
        }
    if verify_auth:
        auth_ok, auth_reason = verify_aws_auth(region)
        if not auth_ok:
            return {
                **base,
                "mode": "error",
                "authenticated": False,
                "credentialsConfigured": True,
                "reason": auth_reason or "aws_access_denied",
            }
        return {
            **base,
            "mode": "connected",
            "authenticated": True,
            "credentialsConfigured": True,
            "reason": None,
        }
    return {
        **base,
        "mode": "unverified",
        "authenticated": False,
        "credentialsConfigured": True,
        "reason": None,
    }


def _invoke_polly(
    client: Any,
    ssml: str,
    language: str,
    voice_id: str,
    engine: str,
) -> bytes:
    response = client.synthesize_speech(
        Text=ssml,
        TextType="ssml",
        OutputFormat="mp3",
        VoiceId=voice_id,
        Engine=engine,
        LanguageCode=language,
    )
    with closing(response["AudioStream"]) as stream:
        return stream.read()


def _is_non_fallback_error(exc: Exception) -> bool:
    if isinstance(exc, (NoCredentialsError, PartialCredentialsError)):
        return True
    if isinstance(exc, ClientError):
        code = str(exc.response.get("Error", {}).get("Code", ""))
        return code in NON_FALLBACK_ERROR_CODES
    return False


def _synthesize_with_fallback(
    ssml: str,
    language: str,
    polly_client: Any | None = None,
) -> tuple[str, str]:
    region = get_polly_region()
    client = polly_client or boto3.client("polly", region_name=region)

    try:
        audio_bytes = _invoke_polly(
            client=client,
            ssml=ssml,
            language=language,
            voice_id=PRIMARY_VOICE_ID,
            engine=PRIMARY_ENGINE,
        )
        voice_id = PRIMARY_VOICE_ID
    except Exception as exc:
        # Never waste a fallback round-trip when credentials or IAM permissions fail.
        if _is_non_fallback_error(exc):
            logger.error(
                "Polly synthesis failed with non-recoverable auth/credential error "
                "for voice=%s language=%s region=%s: %s",
                PRIMARY_VOICE_ID,
                language,
                region,
                type(exc).__name__,
            )
            raise
        logger.warning(
            "Primary Polly neural synthesis failed for voice=%s language=%s region=%s; "
            "falling back to %s (%s): %s",
            PRIMARY_VOICE_ID,
            language,
            region,
            FALLBACK_VOICE_ID,
            FALLBACK_ENGINE,
            exc,
        )
        audio_bytes = _invoke_polly(
            client=client,
            ssml=ssml,
            language=language,
            voice_id=FALLBACK_VOICE_ID,
            engine=FALLBACK_ENGINE,
        )
        voice_id = FALLBACK_VOICE_ID

    return voice_id, base64.b64encode(audio_bytes).decode("ascii")


def classify_polly_error(exc: Exception) -> tuple[int, str, str]:
    """Map boto3/Polly exceptions to safe HTTP status, error code, and message."""
    if isinstance(exc, (NoCredentialsError, PartialCredentialsError)):
        return (
            503,
            "aws_credentials_missing",
            "AWS credentials are not configured on the backend for Amazon Polly.",
        )
    if isinstance(exc, ClientError):
        aws_code = str(exc.response.get("Error", {}).get("Code", ""))
        if aws_code in NON_FALLBACK_ERROR_CODES:
            return (
                503,
                "aws_access_denied",
                "Backend AWS credentials lack permission or are invalid for Amazon Polly.",
            )
        if aws_code in {"ValidationException", "InvalidSsmlException", "UnsupportedPlsAlphabetException"}:
            return (
                502,
                "polly_validation_error",
                "Amazon Polly rejected the voice request for the configured region or engine.",
            )
    if isinstance(exc, BotoCoreError):
        return (
            503,
            "polly_connection_error",
            "Backend could not reach Amazon Polly in the configured AWS region.",
        )
    return (
        502,
        "polly_synthesis_failed",
        "Failed to synthesize audio from Amazon Polly.",
    )


def _build_dynamic_ssml(text: str, state: str, language: str) -> tuple[str, str]:
    """Wrap sanitized plain announcement text into Neural-safe Amazon Polly SSML."""
    cleaned = " ".join(str(text).split()).strip()
    if not cleaned:
        raise ValueError("Announcement text cannot be empty.")
    if len(cleaned) > _MAX_CUSTOM_TEXT_LEN:
        raise ValueError(
            f"Announcement text must be {_MAX_CUSTOM_TEXT_LEN} characters or fewer."
        )
    if state not in VALID_STATES:
        raise ValueError(
            f"Unsupported state '{state}'. Must be one of: {sorted(VALID_STATES)}."
        )
    if language not in VALID_LANGUAGES:
        raise ValueError(
            f"Unsupported language '{language}'. Must be one of: {sorted(VALID_LANGUAGES)}."
        )
    rate = "96%" if state == "PILEUP_RISK" else "98%" if state == "PATCHY_FOG" else "100%"
    ssml = f'<speak><lang xml:lang="{language}"><prosody rate="{rate}">{escape(cleaned)}</prosody></lang></speak>'
    return cleaned, ssml


def synthesize_voice_alert(
    corridor_id: str,
    geohash: str,
    state: str,
    language: str,
    distance_meters: float | int,
    recommended_speed_kmph: float | int,
    polly_client: Any | None = None,
    force_mock: bool | None = None,
    announcement_text: str | None = None,
) -> dict[str, Any]:
    """Synthesize or serve cached MP3 alert audio for a corridor safety event."""
    start = time.perf_counter()

    if announcement_text is not None and str(announcement_text).strip():
        alert_text, ssml = _build_dynamic_ssml(announcement_text, state, language)
        text_digest = hashlib.sha256(alert_text.encode("utf-8")).hexdigest()[:16]
        rounded_dist = 0
        safe_speed = 0
    else:
        rendered = render_voice_alert(
            state=state,
            language=language,
            distance_meters=distance_meters,
            recommended_speed_kmph=recommended_speed_kmph,
        )
        alert_text = rendered.alert_text
        ssml = rendered.ssml
        rounded_dist = rendered.rounded_distance_meters
        safe_speed = rendered.recommended_speed_kmph
        text_digest = ""

    mock_mode = _is_mock_enabled() if force_mock is None else bool(force_mock)
    cache_key: _CacheKey = (
        state,
        language,
        rounded_dist,
        safe_speed,
        mock_mode,
        text_digest,
    )

    with _cache_lock:
        cached_entry = _voice_cache.get(cache_key)
        if cached_entry is not None:
            _voice_cache.move_to_end(cache_key)
            latency_ms = int(round((time.perf_counter() - start) * 1000))
            return {
                "language": language,
                "voiceId": cached_entry["voiceId"],
                "alertText": alert_text,
                "audioBase64": cached_entry["audioBase64"],
                "mimeType": MIME_TYPE,
                "cached": True,
                "latencyMs": latency_ms,
            }

    if mock_mode:
        voice_id = PRIMARY_VOICE_ID
        audio_b64 = MOCK_SILENT_MP3_BASE64
    else:
        voice_id, audio_b64 = _synthesize_with_fallback(
            ssml=ssml,
            language=language,
            polly_client=polly_client,
        )

    with _cache_lock:
        _voice_cache[cache_key] = {
            "voiceId": voice_id,
            "audioBase64": audio_b64,
        }
        _voice_cache.move_to_end(cache_key)
        while len(_voice_cache) > MAX_CACHE_SIZE:
            _voice_cache.popitem(last=False)

    latency_ms = int(round((time.perf_counter() - start) * 1000))
    return {
        "language": language,
        "voiceId": voice_id,
        "alertText": alert_text,
        "audioBase64": audio_b64,
        "mimeType": MIME_TYPE,
        "cached": False,
        "latencyMs": latency_ms,
    }
