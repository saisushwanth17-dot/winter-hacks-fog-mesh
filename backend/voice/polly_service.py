"""Amazon Polly synthesis service with Neural-to-Standard fallback and LRU caching."""

from __future__ import annotations

import base64
import logging
import os
import threading
import time
from collections import OrderedDict
from contextlib import closing
from typing import Any, Final

import boto3

try:
    from .templates import render_voice_alert
except ImportError:  # AWS Lambda flat CodeUri layout
    from templates import render_voice_alert

logger = logging.getLogger(__name__)

PRIMARY_VOICE_ID: Final[str] = "Kajal"
PRIMARY_ENGINE: Final[str] = "neural"
FALLBACK_VOICE_ID: Final[str] = "Aditi"
FALLBACK_ENGINE: Final[str] = "standard"
MIME_TYPE: Final[str] = "audio/mpeg"
MAX_CACHE_SIZE: Final[int] = 256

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

_CacheKey = tuple[str, str, int, int, bool]
_voice_cache: OrderedDict[_CacheKey, dict[str, str]] = OrderedDict()
_cache_lock = threading.Lock()


def clear_voice_cache() -> None:
    """Clear the module-level Polly audio cache (primarily for unit tests)."""
    with _cache_lock:
        _voice_cache.clear()


def _is_mock_enabled() -> bool:
    return os.getenv("MOCK_POLLY", "").strip().lower() in {"1", "true", "yes", "on"}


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


def _synthesize_with_fallback(
    ssml: str,
    language: str,
    polly_client: Any | None = None,
) -> tuple[str, str]:
    region = os.getenv("AWS_REGION", "ap-south-1")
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
        logger.warning(
            "Primary Polly neural synthesis failed for voice=%s language=%s; "
            "falling back to %s (%s): %s",
            PRIMARY_VOICE_ID,
            language,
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


def synthesize_voice_alert(
    corridor_id: str,
    geohash: str,
    state: str,
    language: str,
    distance_meters: float | int,
    recommended_speed_kmph: float | int,
    polly_client: Any | None = None,
) -> dict[str, Any]:
    """Synthesize or serve cached MP3 alert audio for a corridor safety event."""
    start = time.perf_counter()

    rendered = render_voice_alert(
        state=state,
        language=language,
        distance_meters=distance_meters,
        recommended_speed_kmph=recommended_speed_kmph,
    )
    mock_mode = _is_mock_enabled()
    cache_key: _CacheKey = (
        rendered.state,
        rendered.language,
        rendered.rounded_distance_meters,
        rendered.recommended_speed_kmph,
        mock_mode,
    )

    with _cache_lock:
        cached_entry = _voice_cache.get(cache_key)
        if cached_entry is not None:
            _voice_cache.move_to_end(cache_key)
            latency_ms = int(round((time.perf_counter() - start) * 1000))
            return {
                "language": rendered.language,
                "voiceId": cached_entry["voiceId"],
                "alertText": rendered.alert_text,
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
            ssml=rendered.ssml,
            language=rendered.language,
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
        "language": rendered.language,
        "voiceId": voice_id,
        "alertText": rendered.alert_text,
        "audioBase64": audio_b64,
        "mimeType": MIME_TYPE,
        "cached": False,
        "latencyMs": latency_ms,
    }
