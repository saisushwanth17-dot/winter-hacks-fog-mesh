"""Local CLI preview for synthesizing Hindi & English PILEUP_RISK MP3 clips."""

from __future__ import annotations

import base64
import os
from pathlib import Path

import boto3
from botocore.exceptions import BotoCoreError, ClientError, NoCredentialsError

try:
    from backend.voice.polly_service import clear_voice_cache, synthesize_voice_alert
except ImportError:  # When executed directly from inside backend/voice/
    from polly_service import clear_voice_cache, synthesize_voice_alert


def _has_valid_aws_credentials() -> bool:
    """Return True only if AWS credentials are present and usable."""
    if os.getenv("MOCK_POLLY", "").strip().lower() in {"1", "true", "yes", "on"}:
        return False
    try:
        region = os.getenv("AWS_REGION", "ap-south-1")
        sts = boto3.client("sts", region_name=region)
        sts.get_caller_identity()
        return True
    except (NoCredentialsError, ClientError, BotoCoreError):
        return False


def main() -> None:
    use_live_polly = _has_valid_aws_credentials()
    if not use_live_polly:
        os.environ["MOCK_POLLY"] = "true"
        print("[local_preview] AWS credentials not detected — using MOCK_POLLY=true.")
    else:
        region = os.getenv("AWS_REGION", "ap-south-1")
        print(f"[local_preview] Using live Amazon Polly in region {region}.")

    clear_voice_cache()
    out_dir = Path(__file__).resolve().parent / "preview_output"
    out_dir.mkdir(parents=True, exist_ok=True)

    for language in ("hi-IN", "en-IN"):
        result = synthesize_voice_alert(
            corridor_id="yamuna-expressway",
            geohash="ttnf2g",
            state="PILEUP_RISK",
            language=language,
            distance_meters=400,
            recommended_speed_kmph=25,
        )
        audio_bytes = base64.b64decode(result["audioBase64"])
        out_path = out_dir / f"pileup_risk_{language.replace('-', '_')}.mp3"
        out_path.write_bytes(audio_bytes)

        print(
            f"  [{language}] voiceId={result['voiceId']} latencyMs={result['latencyMs']} "
            f"bytes={len(audio_bytes)} -> {out_path}"
        )
        print(f"           alertText: {result['alertText']}")


if __name__ == "__main__":
    main()
