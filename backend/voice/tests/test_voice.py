"""Unit tests for the Amazon Polly voice alert service and Lambda handler."""

from __future__ import annotations

import base64
import io
import json
import xml.etree.ElementTree as ET
from typing import Any

import pytest
from botocore.exceptions import ClientError

from backend.voice import handler, polly_service, templates

ALLOWED_SSML_TAGS = {"speak", "break", "prosody", "lang"}
EXPECTED_RESPONSE_KEYS = {
    "language",
    "voiceId",
    "alertText",
    "audioBase64",
    "mimeType",
    "cached",
    "latencyMs",
}


class FakePollyClient:
    """In-memory mock boto3 Polly client for testing synthesis and fallback."""

    def __init__(self, fail_neural: bool = False, fail_all: bool = False) -> None:
        self.fail_neural = fail_neural
        self.fail_all = fail_all
        self.calls: list[dict[str, Any]] = []

    def synthesize_speech(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        if self.fail_all:
            raise ClientError(
                {"Error": {"Code": "ServiceFailure", "Message": "Polly unavailable"}},
                "SynthesizeSpeech",
            )
        if self.fail_neural and kwargs.get("Engine") == "neural":
            raise ClientError(
                {"Error": {"Code": "ValidationException", "Message": "Neural unsupported"}},
                "SynthesizeSpeech",
            )
        fake_mp3 = b"ID3-TEST-" + kwargs["VoiceId"].encode("ascii")
        return {"AudioStream": io.BytesIO(fake_mp3)}


@pytest.fixture(autouse=True)
def reset_env_and_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ensure clean cache and env state before every test."""
    polly_service.clear_voice_cache()
    monkeypatch.delenv("MOCK_POLLY", raising=False)


@pytest.mark.parametrize("state", sorted(templates.VALID_STATES))
@pytest.mark.parametrize("language", sorted(templates.VALID_LANGUAGES))
def test_ssml_valid_and_neural_safe(state: str, language: str) -> None:
    """Verify valid XML SSML using only Polly Neural-safe tags and attributes."""
    rendered = templates.render_voice_alert(
        state=state,
        language=language,
        distance_meters=412,
        recommended_speed_kmph=25,
    )

    root = ET.fromstring(rendered.ssml)
    assert root.tag == "speak"

    for elem in root.iter():
        assert elem.tag in ALLOWED_SSML_TAGS, f"Forbidden SSML tag: {elem.tag}"
        assert "pitch" not in elem.attrib, "Neural voices reject pitch attribute"

    assert "<emphasis" not in rendered.ssml.lower()
    assert "400" in rendered.alert_text
    assert "25" in rendered.alert_text
    # Keep alerts ultra-short (<4s spoken): <= 18 words
    assert len(rendered.alert_text.split()) <= 18


def test_hindi_and_english_template_scripts() -> None:
    """Ensure hi-IN uses Devanagari Hindi and en-IN uses crisp English."""
    hi = templates.render_voice_alert("PILEUP_RISK", "hi-IN", 400, 25)
    en = templates.render_voice_alert("PILEUP_RISK", "en-IN", 400, 25)

    assert any("\u0900" <= ch <= "\u097f" for ch in hi.alert_text)
    assert "Warning!" in en.alert_text
    assert "400" in hi.alert_text and "25" in hi.alert_text
    assert "400" in en.alert_text and "25" in en.alert_text


@pytest.mark.parametrize(
    ("raw_dist", "expected"),
    [
        (0, 0),
        (10, 50),
        (24, 50),
        (25, 50),
        (390, 400),
        (400, 400),
        (424, 400),
        (425, 450),
        (430, 450),
    ],
)
def test_distance_rounding_nearest_50m(raw_dist: int, expected: int) -> None:
    assert templates.round_distance_meters(raw_dist) == expected


def test_cache_miss_then_hit_including_rounded_distance() -> None:
    """First call synthesizes (cached=False); equivalent rounded input hits cache."""
    fake_client = FakePollyClient()

    first = polly_service.synthesize_voice_alert(
        corridor_id="yamuna-expressway",
        geohash="ttnf2g",
        state="PILEUP_RISK",
        language="hi-IN",
        distance_meters=418,
        recommended_speed_kmph=25,
        polly_client=fake_client,
    )
    second = polly_service.synthesize_voice_alert(
        corridor_id="yamuna-expressway",
        geohash="ttnf2g",
        state="PILEUP_RISK",
        language="hi-IN",
        distance_meters=388,  # Also rounds to 400m -> cache hit!
        recommended_speed_kmph=25,
        polly_client=fake_client,
    )

    assert first["cached"] is False
    assert first["voiceId"] == "Kajal"
    assert first["mimeType"] == "audio/mpeg"
    assert isinstance(first["latencyMs"], int) and first["latencyMs"] >= 0
    assert base64.b64decode(first["audioBase64"]) == b"ID3-TEST-Kajal"

    assert second["cached"] is True
    assert second["audioBase64"] == first["audioBase64"]
    assert len(fake_client.calls) == 1
    assert fake_client.calls[0]["Engine"] == "neural"
    assert fake_client.calls[0]["VoiceId"] == "Kajal"


def test_fallback_from_kajal_neural_to_aditi_standard() -> None:
    """Fallback to Aditi (standard) when Kajal (neural) fails."""
    fake_client = FakePollyClient(fail_neural=True)

    result = polly_service.synthesize_voice_alert(
        corridor_id="yamuna-expressway",
        geohash="ttnf2g",
        state="PATCHY_FOG",
        language="en-IN",
        distance_meters=350,
        recommended_speed_kmph=45,
        polly_client=fake_client,
    )

    assert result["voiceId"] == "Aditi"
    assert result["cached"] is False
    assert base64.b64decode(result["audioBase64"]) == b"ID3-TEST-Aditi"
    assert len(fake_client.calls) == 2
    assert fake_client.calls[0]["VoiceId"] == "Kajal"
    assert fake_client.calls[0]["Engine"] == "neural"
    assert fake_client.calls[1]["VoiceId"] == "Aditi"
    assert fake_client.calls[1]["Engine"] == "standard"


def test_mock_polly_returns_valid_mp3_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    """MOCK_POLLY=true returns valid silent MP3 bytes without AWS calls."""
    monkeypatch.setenv("MOCK_POLLY", "true")

    result = polly_service.synthesize_voice_alert(
        corridor_id="yamuna-expressway",
        geohash="ttnf2g",
        state="CLEAR",
        language="en-IN",
        distance_meters=500,
        recommended_speed_kmph=80,
    )

    assert result["voiceId"] == "Kajal"
    assert result["mimeType"] == "audio/mpeg"
    assert result["cached"] is False
    decoded = base64.b64decode(result["audioBase64"])
    assert len(decoded) > 100
    assert decoded.startswith(b"ID3")


def _assert_cors_headers(headers: dict[str, str]) -> None:
    assert headers["Access-Control-Allow-Origin"] == "*"
    assert "Content-Type" in headers["Access-Control-Allow-Headers"]
    assert "POST" in headers["Access-Control-Allow-Methods"]
    assert "OPTIONS" in headers["Access-Control-Allow-Methods"]


def test_lambda_handler_http_api_v2_200(monkeypatch: pytest.MonkeyPatch) -> None:
    """API Gateway HTTP API (v2) valid request returns 200 and full contract."""
    monkeypatch.setenv("MOCK_POLLY", "true")
    payload = {
        "corridorId": "yamuna-expressway",
        "geohash": "ttnf2g",
        "state": "PILEUP_RISK",
        "language": "hi-IN",
        "distanceMeters": 400,
        "recommendedSpeedKmph": 25,
    }
    event = {
        "version": "2.0",
        "requestContext": {"requestId": "req-v2", "http": {"method": "POST"}},
        "body": json.dumps(payload),
        "isBase64Encoded": False,
    }

    response = handler.lambda_handler(event, None)
    assert response["statusCode"] == 200
    _assert_cors_headers(response["headers"])

    body = json.loads(response["body"])
    assert set(body.keys()) == EXPECTED_RESPONSE_KEYS
    assert body["language"] == "hi-IN"
    assert body["mimeType"] == "audio/mpeg"
    assert body["cached"] is False


def test_lambda_handler_rest_api_v1_base64_200(monkeypatch: pytest.MonkeyPatch) -> None:
    """API Gateway REST API (v1) base64-encoded request returns 200 and CORS."""
    monkeypatch.setenv("MOCK_POLLY", "true")
    payload = {
        "corridorId": "nh-44",
        "geohash": "ttnf9a",
        "state": "PATCHY_FOG",
        "language": "en-IN",
        "distanceMeters": 270,
        "recommendedSpeedKmph": 40,
    }
    encoded = base64.b64encode(json.dumps(payload).encode("utf-8")).decode("ascii")
    event = {
        "httpMethod": "POST",
        "requestContext": {"requestId": "req-v1"},
        "body": encoded,
        "isBase64Encoded": True,
    }

    response = handler.lambda_handler(event, None)
    assert response["statusCode"] == 200
    _assert_cors_headers(response["headers"])

    body = json.loads(response["body"])
    assert set(body.keys()) == EXPECTED_RESPONSE_KEYS
    assert "250" in body["alertText"]


def test_lambda_handler_options_preflight() -> None:
    event = {"requestContext": {"http": {"method": "OPTIONS"}}}
    response = handler.lambda_handler(event, None)
    assert response["statusCode"] == 200
    _assert_cors_headers(response["headers"])


@pytest.mark.parametrize(
    "event",
    [
        {"requestContext": {"http": {"method": "POST"}}},
        {"requestContext": {"http": {"method": "POST"}}, "body": "{bad json"},
        {"requestContext": {"http": {"method": "POST"}}, "body": "[]"},
        {
            "httpMethod": "POST",
            "body": json.dumps({"corridorId": "yamuna-expressway"}),
        },
        {
            "httpMethod": "POST",
            "body": json.dumps(
                {
                    "corridorId": "yamuna-expressway",
                    "geohash": "ttnf2g",
                    "state": "UNKNOWN_STATE",
                    "language": "hi-IN",
                    "distanceMeters": 400,
                    "recommendedSpeedKmph": 25,
                }
            ),
        },
        {
            "httpMethod": "POST",
            "body": json.dumps(
                {
                    "corridorId": "yamuna-expressway",
                    "geohash": "ttnf2g",
                    "state": "PILEUP_RISK",
                    "language": "fr-FR",
                    "distanceMeters": 400,
                    "recommendedSpeedKmph": 25,
                }
            ),
        },
        {
            "httpMethod": "POST",
            "body": json.dumps(
                {
                    "corridorId": "yamuna-expressway",
                    "geohash": "ttnf2g",
                    "state": "PILEUP_RISK",
                    "language": "hi-IN",
                    "distanceMeters": -10,
                    "recommendedSpeedKmph": 25,
                }
            ),
        },
        {
            "httpMethod": "POST",
            "body": json.dumps(
                {
                    "corridorId": "yamuna-expressway",
                    "geohash": "ttnf2g",
                    "state": "PILEUP_RISK",
                    "language": "hi-IN",
                    "distanceMeters": 400,
                    "recommendedSpeedKmph": True,
                }
            ),
        },
    ],
)
def test_lambda_handler_invalid_payloads_return_400_with_cors(
    event: dict[str, Any],
) -> None:
    response = handler.lambda_handler(event, None)
    assert response["statusCode"] == 400
    _assert_cors_headers(response["headers"])
    body = json.loads(response["body"])
    assert "error" in body


def test_lambda_handler_polly_failure_returns_500_with_cors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    failing_client = FakePollyClient(fail_all=True)
    monkeypatch.setattr(
        polly_service.boto3, "client", lambda *args, **kwargs: failing_client
    )

    event = {
        "requestContext": {"http": {"method": "POST"}},
        "body": json.dumps(
            {
                "corridorId": "yamuna-expressway",
                "geohash": "ttnf2g",
                "state": "PILEUP_RISK",
                "language": "hi-IN",
                "distanceMeters": 400,
                "recommendedSpeedKmph": 25,
            }
        ),
    }

    response = handler.lambda_handler(event, None)
    assert response["statusCode"] == 500
    _assert_cors_headers(response["headers"])
    body = json.loads(response["body"])
    assert body["error"] == "Failed to synthesize voice alert."


def test_polly_runtime_status_and_error_classification(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify safe non-secret diagnostics, real STS auth verification, and non-fallback auth handling."""
    from botocore.exceptions import NoCredentialsError

    monkeypatch.delenv("AWS_REGION", raising=False)
    monkeypatch.setenv("AWS_DEFAULT_REGION", "ap-south-1")
    monkeypatch.setattr(polly_service, "has_aws_credentials", lambda: False)

    status = polly_service.get_polly_runtime_status(verify_auth=True)
    assert status["mode"] == "unavailable"
    assert status["authenticated"] is False
    assert status["reason"] == "aws_credentials_missing"
    assert status["region"] == "ap-south-1"
    assert status["voiceId"] == "Kajal"
    assert status["engine"] == "neural"
    assert "en-IN" in status["languages"] and "hi-IN" in status["languages"]

    monkeypatch.setattr(polly_service, "has_aws_credentials", lambda: True)
    unverified = polly_service.get_polly_runtime_status(verify_auth=False)
    assert unverified["mode"] == "unverified"
    assert unverified["authenticated"] is False

    monkeypatch.setattr(polly_service, "verify_aws_auth", lambda region=None: (True, None))
    connected = polly_service.get_polly_runtime_status(verify_auth=True)
    assert connected["mode"] == "connected"
    assert connected["authenticated"] is True
    assert connected["reason"] is None

    monkeypatch.setattr(
        polly_service, "verify_aws_auth", lambda region=None: (False, "aws_access_denied")
    )
    auth_err = polly_service.get_polly_runtime_status(verify_auth=True)
    assert auth_err["mode"] == "error"
    assert auth_err["authenticated"] is False
    assert auth_err["reason"] == "aws_access_denied"

    # NoCredentialsError must return 503 aws_credentials_missing
    code, err_id, msg = polly_service.classify_polly_error(NoCredentialsError())
    assert code == 503
    assert err_id == "aws_credentials_missing"
    assert "AWS credentials" in msg

    # AccessDenied must NOT fall back from Kajal neural to Aditi standard
    class AccessDeniedPollyClient:
        def __init__(self) -> None:
            self.calls = 0

        def synthesize_speech(self, **kwargs: Any) -> dict[str, Any]:
            self.calls += 1
            raise ClientError(
                {"Error": {"Code": "AccessDeniedException", "Message": "Denied"}},
                "SynthesizeSpeech",
            )

    denied_client = AccessDeniedPollyClient()
    with pytest.raises(ClientError):
        polly_service.synthesize_voice_alert(
            corridor_id="yamuna-expressway",
            geohash="ttnf2g",
            state="PILEUP_RISK",
            language="hi-IN",
            distance_meters=400,
            recommended_speed_kmph=25,
            polly_client=denied_client,
            force_mock=False,
        )
    assert denied_client.calls == 1
    code, err_id, _ = polly_service.classify_polly_error(
        ClientError(
            {"Error": {"Code": "AccessDeniedException", "Message": "Denied"}},
            "SynthesizeSpeech",
        )
    )
    assert code == 503
    assert err_id == "aws_access_denied"


def test_dynamic_announcement_text_escapes_ssml_and_isolates_cache() -> None:
    """Dynamic EN/HI text uses Kajal Neural SSML safely and caches by text digest."""
    fake_client = FakePollyClient()

    en_res = polly_service.synthesize_voice_alert(
        corridor_id="yamuna-expressway",
        geohash="ttnf8v",
        state="PILEUP_RISK",
        language="en-IN",
        distance_meters=20,
        recommended_speed_kmph=25,
        polly_client=fake_client,
        force_mock=False,
        announcement_text="Alert <test> & slow to 25 km/h.",
    )
    hi_res = polly_service.synthesize_voice_alert(
        corridor_id="yamuna-expressway",
        geohash="ttnf8v",
        state="PILEUP_RISK",
        language="hi-IN",
        distance_meters=20,
        recommended_speed_kmph=25,
        polly_client=fake_client,
        force_mock=False,
        announcement_text="चेतावनी। गति 25 किमी/घंटा रखें।",
    )

    assert en_res["voiceId"] == "Kajal" and en_res["cached"] is False
    assert hi_res["voiceId"] == "Kajal" and hi_res["cached"] is False
    assert len(fake_client.calls) == 2
    assert fake_client.calls[0]["LanguageCode"] == "en-IN"
    assert fake_client.calls[0]["Engine"] == "neural"
    assert "&lt;test&gt; &amp;" in fake_client.calls[0]["Text"]
    assert ET.fromstring(fake_client.calls[0]["Text"]).tag == "speak"
    assert fake_client.calls[1]["LanguageCode"] == "hi-IN"
    assert fake_client.calls[1]["Engine"] == "neural"
    assert ET.fromstring(fake_client.calls[1]["Text"]).tag == "speak"


def test_force_mock_does_not_mutate_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Thread-safe force_mock overrides MOCK_POLLY without changing os.environ."""
    import os

    monkeypatch.delenv("MOCK_POLLY", raising=False)
    result = polly_service.synthesize_voice_alert(
        corridor_id="yamuna-expressway",
        geohash="ttnf2g",
        state="PILEUP_RISK",
        language="hi-IN",
        distance_meters=200,
        recommended_speed_kmph=25,
        force_mock=True,
    )
    assert result["voiceId"] == "Kajal"
    assert "MOCK_POLLY" not in os.environ
