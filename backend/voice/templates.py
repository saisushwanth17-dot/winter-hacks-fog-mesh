"""Ultra-short (<4s), Neural-safe SSML and display templates for voice alerts."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final
from xml.sax.saxutils import escape

VALID_STATES: Final[frozenset[str]] = frozenset(
    {"PATCHY_FOG", "PILEUP_RISK", "CLEAR"}
)
VALID_LANGUAGES: Final[frozenset[str]] = frozenset({"hi-IN", "en-IN"})


@dataclass(frozen=True)
class RenderedAlert:
    """Rendered plain-text subtitle and Polly Neural-safe SSML payload."""

    state: str
    language: str
    rounded_distance_meters: int
    recommended_speed_kmph: int
    alert_text: str
    ssml: str


def round_distance_meters(distance_meters: float | int) -> int:
    """Round distance to the nearest 50m (half-up) to maximize Polly cache hits."""
    if isinstance(distance_meters, bool):
        raise ValueError("distanceMeters must be a number, not bool.")
    value = float(distance_meters)
    if value < 0:
        raise ValueError("distanceMeters must be non-negative.")
    # Clamp tiny positive distances (e.g. 12m) to 50m so drivers never hear '0 meters ahead'.
    if 0 < value < 25:
        return 50
    return int((value + 25.0) // 50.0) * 50


def normalize_speed_kmph(recommended_speed_kmph: float | int) -> int:
    """Validate and round recommended speed to an integer km/h."""
    if isinstance(recommended_speed_kmph, bool):
        raise ValueError("recommendedSpeedKmph must be a number, not bool.")
    value = float(recommended_speed_kmph)
    if value <= 0 or value > 250:
        raise ValueError("recommendedSpeedKmph must be between 1 and 250.")
    return int(round(value))


# Critical SSML rule for Amazon Polly Neural voices (e.g., Kajal):
# ONLY use <speak>, <break time="..."/>, <prosody rate="...">, and <lang>.
# NEVER use <emphasis> or `pitch` attributes.
_TEMPLATES: Final[dict[tuple[str, str], tuple[str, str]]] = {
    ("PILEUP_RISK", "hi-IN"): (
        "चेतावनी! {dist} मीटर आगे घना कोहरा है। रफ़्तार {speed} रखें और हैज़र्ड लाइट जलाएं।",
        '<speak><lang xml:lang="hi-IN"><prosody rate="108%">'
        'चेतावनी!<break time="180ms"/> {dist} मीटर आगे घना कोहरा है।'
        '<break time="150ms"/> रफ़्तार {speed} रखें और हैज़र्ड लाइट जलाएं।'
        "</prosody></lang></speak>",
    ),
    ("PATCHY_FOG", "hi-IN"): (
        "सावधान! {dist} मीटर आगे हल्का कोहरा है। रफ़्तार {speed} तक कम करें।",
        '<speak><lang xml:lang="hi-IN"><prosody rate="105%">'
        'सावधान!<break time="180ms"/> {dist} मीटर आगे हल्का कोहरा है।'
        '<break time="120ms"/> रफ़्तार {speed} तक कम करें।'
        "</prosody></lang></speak>",
    ),
    ("CLEAR", "hi-IN"): (
        "रास्ता साफ़ है। {dist} मीटर आगे दृश्यता सामान्य है। सुरक्षित रफ़्तार {speed} रखें।",
        '<speak><lang xml:lang="hi-IN"><prosody rate="105%">'
        'रास्ता साफ़ है।<break time="150ms"/> {dist} मीटर आगे दृश्यता सामान्य है। '
        "सुरक्षित रफ़्तार {speed} रखें।"
        "</prosody></lang></speak>",
    ),
    ("PILEUP_RISK", "en-IN"): (
        "Warning! Dense black fog {dist} meters ahead. Slow to {speed} and turn on hazard lights.",
        '<speak><lang xml:lang="en-IN"><prosody rate="108%">'
        'Warning!<break time="180ms"/> Dense black fog {dist} meters ahead.'
        '<break time="150ms"/> Slow to {speed} and turn on hazard lights.'
        "</prosody></lang></speak>",
    ),
    ("PATCHY_FOG", "en-IN"): (
        "Caution! Patchy fog {dist} meters ahead. Reduce speed to {speed} kilometers per hour.",
        '<speak><lang xml:lang="en-IN"><prosody rate="105%">'
        'Caution!<break time="180ms"/> Patchy fog {dist} meters ahead.'
        '<break time="120ms"/> Reduce speed to {speed} kilometers per hour.'
        "</prosody></lang></speak>",
    ),
    ("CLEAR", "en-IN"): (
        "All clear. Visibility normal {dist} meters ahead. Safe speed {speed} kilometers per hour.",
        '<speak><lang xml:lang="en-IN"><prosody rate="105%">'
        'All clear.<break time="150ms"/> Visibility normal {dist} meters ahead. '
        "Safe speed {speed} kilometers per hour."
        "</prosody></lang></speak>",
    ),
}


def render_voice_alert(
    state: str,
    language: str,
    distance_meters: float | int,
    recommended_speed_kmph: float | int,
) -> RenderedAlert:
    """Render both UI display text and Neural-compatible SSML for a corridor alert."""
    if state not in VALID_STATES:
        raise ValueError(
            f"Unsupported state '{state}'. Must be one of: {sorted(VALID_STATES)}."
        )
    if language not in VALID_LANGUAGES:
        raise ValueError(
            f"Unsupported language '{language}'. Must be one of: {sorted(VALID_LANGUAGES)}."
        )

    rounded_dist = round_distance_meters(distance_meters)
    safe_speed = normalize_speed_kmph(recommended_speed_kmph)

    text_tpl, ssml_tpl = _TEMPLATES[(state, language)]
    safe_dist_str = escape(str(rounded_dist))
    safe_speed_str = escape(str(safe_speed))

    return RenderedAlert(
        state=state,
        language=language,
        rounded_distance_meters=rounded_dist,
        recommended_speed_kmph=safe_speed,
        alert_text=text_tpl.format(dist=rounded_dist, speed=safe_speed),
        ssml=ssml_tpl.format(dist=safe_dist_str, speed=safe_speed_str),
    )
