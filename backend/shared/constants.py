"""Locked system constants for the Black-Fog Consensus Engine & API contracts."""

from __future__ import annotations

from typing import Final

# Spatial-Temporal Consensus Constants (Locked)
WINDOW_SEC: Final[int] = 180
HALF_LIFE_SEC: Final[int] = 60
DECAY_LAMBDA: Final[float] = 0.01155  # ln(2) / 60
MIN_VEHICLES_PATCHY: Final[int] = 2
SCORE_PATCHY: Final[float] = 0.45
MIN_VEHICLES_PILEUP: Final[int] = 3
SCORE_PILEUP: Final[float] = 0.72
TTL_SEC: Final[int] = 600
GEOHASH_PRECISION: Final[int] = 6

# Segment States
STATE_CLEAR: Final[str] = "CLEAR"
STATE_PATCHY_FOG: Final[str] = "PATCHY_FOG"
STATE_PILEUP_RISK: Final[str] = "PILEUP_RISK"

VALID_STATES: Final[tuple[str, ...]] = (
    STATE_CLEAR,
    STATE_PATCHY_FOG,
    STATE_PILEUP_RISK,
)

STATE_SEVERITY_RANK: Final[dict[str, int]] = {
    STATE_CLEAR: 0,
    STATE_PATCHY_FOG: 1,
    STATE_PILEUP_RISK: 2,
}

RECOMMENDED_SPEED_BY_STATE: Final[dict[str, int]] = {
    STATE_CLEAR: 90,
    STATE_PATCHY_FOG: 45,
    STATE_PILEUP_RISK: 25,
}

# YEIDA / NHAI Official Winter Fog Speed Limits for Heavy Motor Vehicles (HMVs: Trucks/Buses)
HEAVY_VEHICLE_SPEED_BY_STATE: Final[dict[str, int]] = {
    STATE_CLEAR: 60,
    STATE_PATCHY_FOG: 45,
    STATE_PILEUP_RISK: 25,
}

SUPPRESSION_REASON_INSUFFICIENT_VEHICLES: Final[str] = (
    "Insufficient independent vehicles (1/3 required)"
)

# Corridor Metadata
DEFAULT_CORRIDOR_ID: Final[str] = "yamuna-expressway"

CORRIDOR_NAMES: Final[dict[str, str]] = {
    "yamuna-expressway": "Yamuna Expressway (Greater Noida -> Agra)",
    "agra-lucknow": "Agra-Lucknow Expressway",
    "nh-44": "NH-44 (Delhi -> Panipat)",
}

# Corridor origin coordinates (lat, lon) for deterministic kmMarker estimation
CORRIDOR_ORIGINS: Final[dict[str, tuple[float, float]]] = {
    "yamuna-expressway": (28.4744, 77.5040),
    "agra-lucknow": (27.1767, 78.0081),
    "nh-44": (28.7041, 77.1025),
}

# DynamoDB Defaults
DEFAULT_TELEMETRY_TABLE: Final[str] = "FogTelemetryEvents"
DEFAULT_SEGMENT_TABLE: Final[str] = "CorridorSegmentState"

# Lifecycle, Validation, and Authoritative Event Constants (Stage N2A)
LIFECYCLE_SK: Final[str] = "META#LIFECYCLE"
LIFECYCLE_SK_PREFIX: Final[str] = "META#"
HAZARD_EVENT_SCHEMA_VERSION: Final[str] = "1.0"
HAZARD_EVENT_TYPE: Final[str] = "HAZARD_STATE_CHANGED"
EVENT_LIFETIME_SEC: Final[int] = WINDOW_SEC
MAX_TELEMETRY_BODY_BYTES: Final[int] = 16384
MAX_FUTURE_SKEW_MS: Final[int] = 60_000
MAX_TELEMETRY_AGE_MS: Final[int] = 3_600_000
MAX_SPEED_KMPH: Final[float] = 300.0
CORRIDOR_ID_PATTERN: Final[str] = r"^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$"
VEHICLE_ID_PATTERN: Final[str] = r"^[A-Za-z0-9._:-]{1,64}$"
GEOHASH_PATTERN: Final[str] = r"^[0-9b-hjkmnp-z]{6}$"
NOTIFICATION_ELIGIBLE_STATES: Final[frozenset[str]] = frozenset(
    {STATE_PATCHY_FOG, STATE_PILEUP_RISK}
)
TRUST_TIER_PUBLIC: Final[str] = "PUBLIC_DEMO"
TRUST_TIER_SIMULATOR: Final[str] = "TRUSTED_SIMULATOR"
VALID_TRUST_TIERS: Final[tuple[str, ...]] = (
    TRUST_TIER_PUBLIC,
    TRUST_TIER_SIMULATOR,
)
