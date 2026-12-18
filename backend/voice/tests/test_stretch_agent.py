"""Unit tests for the isolated Strands Agents + Bedrock Nova Lite stretch briefer."""

from __future__ import annotations

import base64
import json
from types import SimpleNamespace
from typing import Any

import pytest

from backend.voice import stretch_agent, stretch_handler

EXPECTED_BRIEF_KEYS = {
    "headline",
    "recommendedAction",
    "nearestSafeExit",
    "safeSpeedKmph",
    "spokenSummary",
    "modelId",
    "latencyMs",
}


@pytest.fixture(autouse=True)
def clear_mock_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MOCK_AGENT", raising=False)
    monkeypatch.delenv("BEDROCK_MODEL_ID", raising=False)


def test_corridor_brief_schema_is_flat_bedrock_compatible() -> None:
    """Bedrock structured output rejects oneOf/anyOf unions; verify flat schema."""
    schema = stretch_agent.CorridorBriefSchema.model_json_schema()
    schema_text = json.dumps(schema)
    assert schema["type"] == "object"
    assert "oneOf" not in schema_text
    assert "anyOf" not in schema_text
    assert "$defs" not in schema_text


def test_get_nearest_safe_exits_tool() -> None:
    res = stretch_agent.get_nearest_safe_exits(42.5)
    assert res["currentKmMarker"] == 42.5
    assert "Jewar Rest Area" in res["nearestSafeExit"]
    assert res["upcomingStops"][0]["distanceAheadKm"] == 2.5
    assert len(res["upcomingStops"]) == 3
    assert res["emergencyContacts"]["tollFree"] == "1800-102-7777"
    assert res["emergencyContacts"]["sectorControlAssistance"] == "7302322130"
    assert res["emergencyContacts"]["nationalEmergency"] == "112"

    jewar = stretch_agent.get_nearest_safe_exits(36.0)
    assert "Jewar Toll Plaza" in jewar["nearestSafeExit"]
    assert jewar["upcomingStops"][0]["kmMarker"] == 38.0

    mathura = stretch_agent.get_nearest_safe_exits(90.0)
    assert "Mathura Toll Plaza" in mathura["nearestSafeExit"]
    assert mathura["upcomingStops"][0]["kmMarker"] == 95.0
    assert mathura["emergencyContacts"]["sectorControlAssistance"] == "8171989008"

    agra = stretch_agent.get_nearest_safe_exits(145.0)
    assert "Agra Toll Plaza" in agra["nearestSafeExit"]
    assert agra["upcomingStops"][0]["kmMarker"] == 150.0
    assert agra["emergencyContacts"]["sectorControlAssistance"] == "8171989008"

    terminal = stretch_agent.get_nearest_safe_exits(170.0)
    assert "Kuberpur Interchange" in terminal["nearestSafeExit"]
    assert terminal["upcomingStops"][0]["distanceAheadKm"] == 0.0


@pytest.mark.parametrize(
    ("state", "visibility", "expected_speed", "expected_heavy_speed", "expected_hazards"),
    [
        ("PILEUP_RISK", 0.10, 20, 20, True),
        ("PILEUP_RISK", 0.20, 25, 20, True),
        ("PATCHY_FOG", 0.45, 45, 30, True),
        ("CLEAR", 0.90, 75, 60, False),
    ],
)
def test_get_fog_protocol_tool(
    state: str,
    visibility: float,
    expected_speed: int,
    expected_heavy_speed: int,
    expected_hazards: bool,
) -> None:
    res = stretch_agent.get_fog_protocol(state=state, visibility_score=visibility)
    assert res["safeSpeedKmph"] == expected_speed
    assert res["heavyVehicleMaxSpeedKmph"] == expected_heavy_speed
    assert res["hazardLights"] is expected_hazards
    assert res["followingDistanceMeters"] >= 50
    assert res["emergencyContacts"]["tollFree"] == "1800-102-7777"
    assert res["emergencyContacts"]["km0To60Control"] == "7302322130"
    assert res["emergencyContacts"]["km60To165Control"] == "8171989008"
    assert res["emergencyContacts"]["nationalEmergency"] == "112"


@pytest.mark.parametrize("language", ["en-IN", "hi-IN"])
@pytest.mark.parametrize("state", ["PILEUP_RISK", "PATCHY_FOG", "CLEAR"])
def test_generate_corridor_brief_mock_contract(
    monkeypatch: pytest.MonkeyPatch, state: str, language: str
) -> None:
    monkeypatch.setenv("MOCK_AGENT", "true")

    brief = stretch_agent.generate_corridor_brief(
        corridor_id="yamuna-expressway",
        geohash="ttnf2g",
        km_marker=42.5,
        state=state,
        consensus_score=0.87,
        active_vehicles=4,
        language=language,
    )

    assert set(brief.keys()) == EXPECTED_BRIEF_KEYS
    assert brief["modelId"] == "apac.amazon.nova-lite-v1:0"
    assert isinstance(brief["safeSpeedKmph"], int)
    assert isinstance(brief["latencyMs"], int) and brief["latencyMs"] >= 0
    assert "Jewar Rest Area" in brief["nearestSafeExit"]
    assert brief["headline"]
    assert brief["recommendedAction"]
    assert brief["spokenSummary"]
    if language == "hi-IN":
        assert any("\u0900" <= ch <= "\u097f" for ch in brief["spokenSummary"])


def test_generate_corridor_brief_live_agent_wiring(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Verify BedrockModel(apac.amazon.nova-lite-v1:0, ap-south-1) + Agent structured output."""
    captured: dict[str, Any] = {}

    class FakeBedrockModel:
        def __init__(self, **kwargs: Any) -> None:
            captured["model_kwargs"] = kwargs

    class FakeAgent:
        def __init__(self, **kwargs: Any) -> None:
            captured["agent_kwargs"] = kwargs

        def __call__(self, prompt: str, **kwargs: Any) -> Any:
            captured["prompt"] = prompt
            captured["call_kwargs"] = kwargs
            return SimpleNamespace(
                structured_output=stretch_agent.CorridorBriefSchema(
                    headline="PILEUP RISK at KM 42.5",
                    recommendedAction="Drop to 25 km/h and exit at Jewar Rest Area.",
                    nearestSafeExit="Jewar Rest Area & Emergency Lay-by (2.5 km ahead)",
                    safeSpeedKmph=25,
                    spokenSummary="Dense fog ahead. Slow to 25 km/h and divert at Jewar Rest Area.",
                )
            )

    monkeypatch.setattr(stretch_agent, "BedrockModel", FakeBedrockModel)
    monkeypatch.setattr(stretch_agent, "Agent", FakeAgent)

    brief = stretch_agent.generate_corridor_brief(
        corridor_id="yamuna-expressway",
        geohash="ttnf2g",
        km_marker=42.5,
        state="PILEUP_RISK",
        consensus_score=0.87,
        active_vehicles=4,
        language="en-IN",
    )

    assert captured["model_kwargs"]["model_id"] == "apac.amazon.nova-lite-v1:0"
    assert captured["model_kwargs"]["region_name"] == "ap-south-1"
    assert len(captured["agent_kwargs"]["tools"]) == 2
    assert captured["agent_kwargs"]["structured_output_model"] is stretch_agent.CorridorBriefSchema
    assert captured["call_kwargs"]["structured_output_model"] is stretch_agent.CorridorBriefSchema
    assert set(brief.keys()) == EXPECTED_BRIEF_KEYS
    assert brief["modelId"] == "apac.amazon.nova-lite-v1:0"
    assert brief["safeSpeedKmph"] == 25


def test_bedrock_model_id_env_override(monkeypatch: pytest.MonkeyPatch) -> None:
    """Verify BEDROCK_MODEL_ID overrides the default apac inference profile."""
    captured: dict[str, Any] = {}

    class FakeBedrockModel:
        def __init__(self, **kwargs: Any) -> None:
            captured["model_kwargs"] = kwargs

    class FakeAgent:
        def __init__(self, **kwargs: Any) -> None:
            captured["agent_kwargs"] = kwargs

        def __call__(self, prompt: str, **kwargs: Any) -> Any:
            return SimpleNamespace(
                structured_output=stretch_agent.CorridorBriefSchema(
                    headline="PATCHY FOG at KM 90.0",
                    recommendedAction="Reduce to 45 km/h.",
                    nearestSafeExit="Mathura Toll Plaza & Food Plaza (5.0 km ahead)",
                    safeSpeedKmph=45,
                    spokenSummary="Patchy fog ahead near Mathura Toll Plaza.",
                )
            )

    monkeypatch.setenv("BEDROCK_MODEL_ID", "apac.amazon.nova-pro-v1:0")
    monkeypatch.setattr(stretch_agent, "BedrockModel", FakeBedrockModel)
    monkeypatch.setattr(stretch_agent, "Agent", FakeAgent)

    brief = stretch_agent.generate_corridor_brief(
        corridor_id="yamuna-expressway",
        geohash="ttnf2g",
        km_marker=90.0,
        state="PATCHY_FOG",
        consensus_score=0.55,
        active_vehicles=2,
        language="en-IN",
    )

    assert captured["model_kwargs"]["model_id"] == "apac.amazon.nova-pro-v1:0"
    assert brief["modelId"] == "apac.amazon.nova-pro-v1:0"


def _assert_cors(headers: dict[str, str]) -> None:
    assert headers["Access-Control-Allow-Origin"] == "*"
    assert "POST" in headers["Access-Control-Allow-Methods"]
    assert "OPTIONS" in headers["Access-Control-Allow-Methods"]


def test_stretch_handler_v2_200(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MOCK_AGENT", "true")
    event = {
        "version": "2.0",
        "pathParameters": {"corridorId": "yamuna-expressway"},
        "requestContext": {"requestId": "brief-v2", "http": {"method": "POST"}},
        "body": json.dumps(
            {
                "geohash": "ttnf2g",
                "kmMarker": 36.0,
                "state": "PILEUP_RISK",
                "consensusScore": 0.89,
                "activeVehicles": 4,
                "language": "hi-IN",
            }
        ),
    }

    resp = stretch_handler.lambda_handler(event, None)
    assert resp["statusCode"] == 200
    _assert_cors(resp["headers"])
    body = json.loads(resp["body"])
    assert set(body.keys()) == EXPECTED_BRIEF_KEYS
    assert "Jewar Toll Plaza" in body["nearestSafeExit"]


def test_stretch_handler_v1_base64_200(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MOCK_AGENT", "true")
    raw = json.dumps(
        {
            "corridorId": "yamuna-expressway",
            "geohash": "ttnf2g",
            "kmMarker": 42.5,
            "state": "PATCHY_FOG",
            "consensusScore": 0.55,
            "activeVehicles": 2,
        }
    )
    event = {
        "httpMethod": "POST",
        "pathParameters": {"corridorId": "yamuna-expressway"},
        "body": base64.b64encode(raw.encode("utf-8")).decode("ascii"),
        "isBase64Encoded": True,
    }

    resp = stretch_handler.lambda_handler(event, None)
    assert resp["statusCode"] == 200
    _assert_cors(resp["headers"])
    body = json.loads(resp["body"])
    assert set(body.keys()) == EXPECTED_BRIEF_KEYS


def test_stretch_handler_options_preflight() -> None:
    resp = stretch_handler.lambda_handler(
        {"requestContext": {"http": {"method": "OPTIONS"}}}, None
    )
    assert resp["statusCode"] == 200
    _assert_cors(resp["headers"])


@pytest.mark.parametrize(
    "event",
    [
        {"requestContext": {"http": {"method": "POST"}}},
        {
            "pathParameters": {"corridorId": "yamuna-expressway"},
            "body": json.dumps({"corridorId": "other-corridor", "geohash": "ttnf2g", "kmMarker": 42, "state": "CLEAR", "consensusScore": 0.1, "activeVehicles": 1}),
        },
        {
            "pathParameters": {"corridorId": "yamuna-expressway"},
            "body": json.dumps({"geohash": "ttnf2g", "kmMarker": -5, "state": "CLEAR", "consensusScore": 0.1, "activeVehicles": 1}),
        },
        {
            "pathParameters": {"corridorId": "yamuna-expressway"},
            "body": json.dumps({"geohash": "ttnf2g", "kmMarker": 42, "state": "CLEAR", "consensusScore": 1.5, "activeVehicles": 1}),
        },
        {
            "pathParameters": {"corridorId": "yamuna-expressway"},
            "body": json.dumps({"geohash": "ttnf2g", "kmMarker": 42, "state": "BAD", "consensusScore": 0.5, "activeVehicles": 1}),
        },
    ],
)
def test_stretch_handler_invalid_returns_400_with_cors(event: dict[str, Any]) -> None:
    resp = stretch_handler.lambda_handler(event, None)
    assert resp["statusCode"] == 400
    _assert_cors(resp["headers"])
    assert "error" in json.loads(resp["body"])


def test_stretch_handler_error_returns_500_with_cors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(**kwargs: Any) -> dict[str, Any]:
        raise RuntimeError("Bedrock throttled")

    monkeypatch.setattr(stretch_handler, "generate_corridor_brief", boom)
    event = {
        "pathParameters": {"corridorId": "yamuna-expressway"},
        "body": json.dumps(
            {
                "geohash": "ttnf2g",
                "kmMarker": 42.5,
                "state": "PILEUP_RISK",
                "consensusScore": 0.87,
                "activeVehicles": 4,
            }
        ),
    }

    resp = stretch_handler.lambda_handler(event, None)
    assert resp["statusCode"] == 500
    _assert_cors(resp["headers"])
    assert json.loads(resp["body"])["error"] == "Failed to generate corridor safety brief."
