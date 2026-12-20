"""Isolated Strands Agents + Amazon Bedrock (Nova Lite) Corridor Safety & Reroute Briefer."""

from __future__ import annotations

import json
import os
import time
from typing import Any, Callable, Final

from pydantic import BaseModel, Field
from strands import Agent, tool
from strands.models import BedrockModel

DEFAULT_MODEL_ID: Final[str] = "apac.amazon.nova-lite-v1:0"
MODEL_ID: Final[str] = DEFAULT_MODEL_ID
DEFAULT_REGION: Final[str] = "ap-south-1"
VALID_STATES: Final[frozenset[str]] = frozenset(
    {"CLEAR", "PATCHY_FOG", "PILEUP_RISK"}
)
VALID_LANGUAGES: Final[frozenset[str]] = frozenset({"hi-IN", "en-IN"})

# Official Yamuna Expressway winter fog speed caps & emergency contacts.
WINTER_CAR_MAX_SPEED_KMPH: Final[int] = 75
WINTER_HEAVY_MAX_SPEED_KMPH: Final[int] = 60
EMERGENCY_CONTACTS: Final[dict[str, str]] = {
    "tollFree": "1800-102-7777",
    "km0To60Control": "7302322130",
    "km60To165Control": "8171989008",
    "nationalEmergency": "112",
}

# Yamuna Expressway (Greater Noida Zero Point KM 0 -> Agra Kuberpur KM 165) safe exits & plazas.
_YAMUNA_WAYPOINTS: Final[tuple[dict[str, Any], ...]] = (
    {"km": 0.0, "name": "Zero Point Interchange (Greater Noida)", "type": "exit"},
    {"km": 23.0, "name": "Dankaur Interchange", "type": "exit"},
    {"km": 38.0, "name": "Jewar Toll Plaza & Trauma Aid", "type": "toll_plaza"},
    {"km": 45.0, "name": "Jewar Rest Area & Emergency Lay-by", "type": "rest_stop"},
    {"km": 56.0, "name": "Tappal Exit (Aligarh Link)", "type": "exit"},
    {"km": 78.0, "name": "Bajna / Raya Interchange", "type": "exit"},
    {"km": 95.0, "name": "Mathura Toll Plaza & Food Plaza", "type": "toll_plaza"},
    {"km": 108.0, "name": "Vrindavan / Mathura Exit", "type": "exit"},
    {"km": 126.0, "name": "Baldeo Rest Stop & Lay-by", "type": "rest_stop"},
    {"km": 150.0, "name": "Agra Toll Plaza & Emergency Bay", "type": "toll_plaza"},
    {"km": 165.0, "name": "Kuberpur Interchange (Agra Ring Road)", "type": "exit"},
)


class CorridorBriefSchema(BaseModel):
    """Structured output contract enforced on the Strands Agent response."""

    headline: str = Field(..., description="Short high-contrast alert headline")
    recommendedAction: str = Field(..., description="Immediate concrete driver/reroute action")
    nearestSafeExit: str = Field(..., description="Nearest upcoming exit, toll plaza, or rest stop")
    safeSpeedKmph: int = Field(..., ge=10, le=120, description="Recommended safe speed in km/h")
    spokenSummary: str = Field(..., description="Crisp 1-2 sentence spoken briefing")


@tool
def get_nearest_safe_exits(km_marker: float) -> dict[str, Any]:
    """Return the nearest upcoming toll plazas, rest stops, and exits along the Yamuna Expressway.

    Args:
        km_marker: Current vehicle or segment kilometer marker along the expressway.
    """
    km_val = float(km_marker)
    upcoming = [wp for wp in _YAMUNA_WAYPOINTS if wp["km"] >= km_val]
    if not upcoming:
        # Beyond terminal marker: point to terminal interchange with 0m ahead.
        terminal = _YAMUNA_WAYPOINTS[-1]
        upcoming_entries = [
            {
                "name": terminal["name"],
                "type": terminal["type"],
                "kmMarker": terminal["km"],
                "distanceAheadKm": 0.0,
                "distanceAheadMeters": 0,
            }
        ]
    else:
        upcoming_entries = [
            {
                "name": wp["name"],
                "type": wp["type"],
                "kmMarker": wp["km"],
                "distanceAheadKm": round(wp["km"] - km_val, 1),
                "distanceAheadMeters": int(round((wp["km"] - km_val) * 1000)),
            }
            for wp in upcoming[:3]
        ]

    nearest = upcoming_entries[0]
    sector_phone = (
        EMERGENCY_CONTACTS["km0To60Control"]
        if km_val <= 60.0
        else EMERGENCY_CONTACTS["km60To165Control"]
    )
    return {
        "currentKmMarker": round(km_val, 1),
        "nearestSafeExit": f"{nearest['name']} ({nearest['distanceAheadKm']} km ahead)",
        "upcomingStops": upcoming_entries,
        "emergencyContacts": {
            "tollFree": EMERGENCY_CONTACTS["tollFree"],
            "sectorControlAssistance": sector_phone,
            "nationalEmergency": EMERGENCY_CONTACTS["nationalEmergency"],
        },
    }


@tool
def get_fog_protocol(state: str, visibility_score: float) -> dict[str, Any]:
    """Return deterministic safe speed, following distance, and lighting protocol for fog state.

    Args:
        state: Segment state (CLEAR, PATCHY_FOG, or PILEUP_RISK).
        visibility_score: Normalized visibility from 0.0 (black fog) to 1.0 (clear).
    """
    vis = max(0.0, min(1.0, float(visibility_score)))
    normalized_state = state.upper()

    if normalized_state == "PILEUP_RISK" or vis < 0.25:
        safe_speed = 20 if vis < 0.12 else 25
        return {
            "state": normalized_state,
            "visibilityScore": round(vis, 2),
            "safeSpeedKmph": safe_speed,
            "heavyVehicleMaxSpeedKmph": 20,
            "followingDistanceMeters": 100,
            "hazardLights": True,
            "lighting": "Low beam + front/rear fog lamps + hazard lights",
            "emergencyContacts": dict(EMERGENCY_CONTACTS),
            "protocolAction": (
                f"Drop to {safe_speed} km/h immediately, activate hazard lights, maintain 100m gap, "
                f"and exit at the nearest toll plaza or rest bay (Helpline: {EMERGENCY_CONTACTS['tollFree']} / {EMERGENCY_CONTACTS['nationalEmergency']})."
            ),
        }

    if normalized_state == "PATCHY_FOG" or vis < 0.65:
        safe_speed = 40 if vis < 0.40 else 45
        return {
            "state": normalized_state,
            "visibilityScore": round(vis, 2),
            "safeSpeedKmph": safe_speed,
            "heavyVehicleMaxSpeedKmph": 30,
            "followingDistanceMeters": 70,
            "hazardLights": True,
            "lighting": "Low beam + fog lamps; avoid overtaking",
            "emergencyContacts": dict(EMERGENCY_CONTACTS),
            "protocolAction": (
                f"Reduce speed to {safe_speed} km/h (heavy vehicles max 30 km/h), switch on fog lamps, "
                "hold 70m following gap, and prepare to pull into the next rest stop if visibility drops."
            ),
        }

    return {
        "state": "CLEAR",
        "visibilityScore": round(vis, 2),
        "safeSpeedKmph": WINTER_CAR_MAX_SPEED_KMPH,
        "heavyVehicleMaxSpeedKmph": WINTER_HEAVY_MAX_SPEED_KMPH,
        "followingDistanceMeters": 50,
        "hazardLights": False,
        "lighting": "Standard low beam",
        "emergencyContacts": dict(EMERGENCY_CONTACTS),
        "protocolAction": (
            f"Maintain winter fog corridor cap: {WINTER_CAR_MAX_SPEED_KMPH} km/h (cars) / "
            f"{WINTER_HEAVY_MAX_SPEED_KMPH} km/h (heavy vehicles) with 50m following distance."
        ),
    }


def _get_model_id() -> str:
    return os.getenv("BEDROCK_MODEL_ID", DEFAULT_MODEL_ID).strip() or DEFAULT_MODEL_ID


def _is_mock_agent_enabled() -> bool:
    return os.getenv("MOCK_AGENT", "").strip().lower() in {"1", "true", "yes", "on"}


def _default_visibility_for_state(state: str, consensus_score: float) -> float:
    if state == "PILEUP_RISK":
        return max(0.05, round(1.0 - min(max(consensus_score, 0.75), 0.95), 2))
    if state == "PATCHY_FOG":
        return max(0.25, round(1.0 - min(max(consensus_score, 0.45), 0.70), 2))
    return 0.92


def _build_mock_brief(
    corridor_id: str,
    geohash: str,
    km_marker: float,
    state: str,
    consensus_score: float,
    active_vehicles: int,
    language: str,
    visibility_score: float,
) -> dict[str, Any]:
    exits_info = get_nearest_safe_exits(km_marker=km_marker)
    protocol = get_fog_protocol(state=state, visibility_score=visibility_score)
    nearest_exit = exits_info["nearestSafeExit"]
    safe_speed = int(protocol["safeSpeedKmph"])

    if language == "hi-IN":
        if state == "PILEUP_RISK":
            headline = f"गंभीर कोहरा अलर्ट — KM {km_marker:.1f} पर पाइल-अप खतरा"
            action = (
                f"रफ़्तार तुरंत {safe_speed} किमी/घंटा करें, हैज़र्ड लाइट जलाएं और "
                f"नज़दीकी सुरक्षित स्थान {nearest_exit} पर रुकें।"
            )
            spoken = (
                f"चेतावनी! यमुना एक्सप्रेसवे के किलोमीटर {km_marker:.0f} पर घना कोहरा है। "
                f"रफ़्तार {safe_speed} रखें और {nearest_exit} पर सुरक्षित बाहर निकलें।"
            )
        elif state == "PATCHY_FOG":
            headline = f"कोहरा चेतावनी — KM {km_marker:.1f} पर दृश्यता कम"
            action = (
                f"रफ़्तार {safe_speed} किमी/घंटा तक कम करें, फ़ॉग लैंप चालू रखें "
                f"और {nearest_exit} के लिए सतर्क रहें।"
            )
            spoken = (
                f"सावधान! आगे हल्का कोहरा है। रफ़्तार {safe_speed} रखें; "
                f"अगला सुरक्षित स्टॉप {nearest_exit} है।"
            )
        else:
            headline = f"मार्ग सामान्य — KM {km_marker:.1f} साफ़"
            action = f"{safe_speed} किमी/घंटा की सुरक्षित रफ़्तार से चलें। अगला पड़ाव: {nearest_exit}।"
            spoken = f"रास्ता साफ़ है। सुरक्षित रफ़्तार {safe_speed} बनाए रखें।"
    else:
        if state == "PILEUP_RISK":
            headline = (
                f"PILEUP RISK at KM {km_marker:.1f} ({corridor_id}, {active_vehicles} vehicles)"
            )
            action = (
                f"{protocol['protocolAction']} Nearest refuge: {nearest_exit}."
            )
            spoken = (
                f"Critical fog alert at kilometer {km_marker:.0f}. Slow to {safe_speed} km/h, "
                f"turn on hazard lights, and divert to {nearest_exit}."
            )
        elif state == "PATCHY_FOG":
            headline = f"PATCHY FOG at KM {km_marker:.1f} (GeoHash {geohash})"
            action = (
                f"{protocol['protocolAction']} Upcoming safe stop: {nearest_exit}."
            )
            spoken = (
                f"Patchy fog ahead near kilometer {km_marker:.0f}. Reduce speed to {safe_speed} km/h; "
                f"next safe exit is {nearest_exit}."
            )
        else:
            headline = f"CORRIDOR CLEAR at KM {km_marker:.1f}"
            action = f"{protocol['protocolAction']} Next exit: {nearest_exit}."
            spoken = (
                f"Corridor clear near kilometer {km_marker:.0f}. "
                f"Maintain safe speed of {safe_speed} km/h."
            )

    return {
        "headline": headline,
        "recommendedAction": action,
        "nearestSafeExit": nearest_exit,
        "safeSpeedKmph": safe_speed,
        "spokenSummary": spoken,
    }


def _create_bedrock_agent(region_name: str, model_id: str | None = None) -> Agent:
    resolved_model_id = model_id or _get_model_id()
    bedrock_model = BedrockModel(
        model_id=resolved_model_id,
        region_name=region_name,
        temperature=0.2,
        max_tokens=450,
    )
    return Agent(
        model=bedrock_model,
        tools=[get_nearest_safe_exits, get_fog_protocol],
        structured_output_model=CorridorBriefSchema,
        callback_handler=None,
        system_prompt=(
            "You are DhundhGuard Corridor Safety Advisor for Indian expressways. "
            "Always call get_nearest_safe_exits and get_fog_protocol first to ground your answer "
            "in deterministic exit distances, winter fog speed caps, and emergency helplines. "
            "Keep guidance calm, concrete, and concise for zero-visibility driving. "
            "Match the requested language (hi-IN or en-IN)."
        ),
    )


def _extract_structured_brief(agent_result: Any) -> dict[str, Any]:
    structured = getattr(agent_result, "structured_output", None)
    if structured is not None:
        if hasattr(structured, "model_dump"):
            return structured.model_dump()
        if isinstance(structured, dict):
            return structured

    raw_text = str(agent_result).strip()
    parsed = json.loads(raw_text)
    validated = CorridorBriefSchema.model_validate(parsed)
    return validated.model_dump()


def generate_corridor_brief(
    corridor_id: str,
    geohash: str,
    km_marker: float,
    state: str,
    consensus_score: float,
    active_vehicles: int,
    language: str = "en-IN",
    visibility_score: float | None = None,
    agent_factory: Callable[[str], Any] | None = None,
) -> dict[str, Any]:
    """Generate a structured safety & reroute briefing for a highway segment."""
    if state not in VALID_STATES:
        raise ValueError(f"Unsupported state '{state}'. Must be one of: {sorted(VALID_STATES)}.")
    if language not in VALID_LANGUAGES:
        raise ValueError(
            f"Unsupported language '{language}'. Must be one of: {sorted(VALID_LANGUAGES)}."
        )

    start = time.perf_counter()
    model_id = _get_model_id()
    km_val = float(km_marker)
    score_val = float(consensus_score)
    vehicles_val = int(active_vehicles)
    vis_val = (
        float(visibility_score)
        if visibility_score is not None
        else _default_visibility_for_state(state, score_val)
    )

    if _is_mock_agent_enabled():
        brief = _build_mock_brief(
            corridor_id=corridor_id,
            geohash=geohash,
            km_marker=km_val,
            state=state,
            consensus_score=score_val,
            active_vehicles=vehicles_val,
            language=language,
            visibility_score=vis_val,
        )
    else:
        region = os.getenv("AWS_REGION", DEFAULT_REGION)
        agent = (
            agent_factory(region)
            if agent_factory
            else _create_bedrock_agent(region, model_id=model_id)
        )
        prompt = (
            f"Corridor: {corridor_id}\n"
            f"GeoHash: {geohash}\n"
            f"KM Marker: {km_val}\n"
            f"Segment State: {state}\n"
            f"Consensus Score: {score_val:.2f}\n"
            f"Active Vehicles in Segment: {vehicles_val}\n"
            f"Estimated Visibility Score: {vis_val:.2f}\n"
            f"Output Language: {language}\n"
            "Call both tools and return the safety and reroute briefing."
        )
        result = agent(prompt, structured_output_model=CorridorBriefSchema)
        brief = _extract_structured_brief(result)

    latency_ms = int(round((time.perf_counter() - start) * 1000))
    return {
        "headline": brief["headline"],
        "recommendedAction": brief["recommendedAction"],
        "nearestSafeExit": brief["nearestSafeExit"],
        "safeSpeedKmph": int(brief["safeSpeedKmph"]),
        "spokenSummary": brief["spokenSummary"],
        "modelId": model_id,
        "latencyMs": latency_ms,
    }
