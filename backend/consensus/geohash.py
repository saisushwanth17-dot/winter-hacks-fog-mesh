"""Pure-Python base32 GeoHash encoder, center decoder, and 8-neighbor lookup.

Zero external C dependencies so AWS SAM zip packaging works across Windows/Linux
without Docker.
"""

from __future__ import annotations

import math
from typing import Final

try:
    from backend.shared.constants import CORRIDOR_ORIGINS, GEOHASH_PRECISION
except ImportError:  # Flat AWS Lambda package layout
    from shared.constants import CORRIDOR_ORIGINS, GEOHASH_PRECISION

_BASE32: Final[str] = "0123456789bcdefghjkmnpqrstuvwxyz"
_DECODE_MAP: Final[dict[str, int]] = {ch: idx for idx, ch in enumerate(_BASE32)}
_BITS: Final[tuple[int, ...]] = (16, 8, 4, 2, 1)


def encode(lat: float, lon: float, precision: int = GEOHASH_PRECISION) -> str:
    """Encode (lat, lon) into a base32 GeoHash string of the given precision."""
    if not (-90.0 <= lat <= 90.0):
        raise ValueError(f"Latitude {lat} out of bounds [-90, 90].")
    if not (-180.0 <= lon <= 180.0):
        raise ValueError(f"Longitude {lon} out of bounds [-180, 180].")
    if precision < 1:
        raise ValueError("GeoHash precision must be >= 1.")

    lat_interval = [-90.0, 90.0]
    lon_interval = [-180.0, 180.0]
    geohash: list[str] = []
    is_even = True
    bit = 0
    ch = 0

    while len(geohash) < precision:
        if is_even:
            mid = (lon_interval[0] + lon_interval[1]) / 2.0
            if lon >= mid:
                ch |= _BITS[bit]
                lon_interval[0] = mid
            else:
                lon_interval[1] = mid
        else:
            mid = (lat_interval[0] + lat_interval[1]) / 2.0
            if lat >= mid:
                ch |= _BITS[bit]
                lat_interval[0] = mid
            else:
                lat_interval[1] = mid

        is_even = not is_even
        if bit < 4:
            bit += 1
        else:
            geohash.append(_BASE32[ch])
            bit = 0
            ch = 0

    return "".join(geohash)


def decode_bbox(geohash: str) -> tuple[float, float, float, float]:
    """Decode a GeoHash into (min_lat, max_lat, min_lon, max_lon)."""
    if not geohash:
        raise ValueError("GeoHash must be a non-empty string.")

    lat_interval = [-90.0, 90.0]
    lon_interval = [-180.0, 180.0]
    is_even = True

    for char in geohash.lower():
        if char not in _DECODE_MAP:
            raise ValueError(f"Invalid GeoHash character: {char!r}")
        cd = _DECODE_MAP[char]
        for mask in _BITS:
            if is_even:
                mid = (lon_interval[0] + lon_interval[1]) / 2.0
                if cd & mask:
                    lon_interval[0] = mid
                else:
                    lon_interval[1] = mid
            else:
                mid = (lat_interval[0] + lat_interval[1]) / 2.0
                if cd & mask:
                    lat_interval[0] = mid
                else:
                    lat_interval[1] = mid
            is_even = not is_even

    return (lat_interval[0], lat_interval[1], lon_interval[0], lon_interval[1])


def decode_center(geohash: str) -> dict[str, float]:
    """Decode a GeoHash into its bounding-box center {'lat': float, 'lon': float}."""
    min_lat, max_lat, min_lon, max_lon = decode_bbox(geohash)
    return {
        "lat": round((min_lat + max_lat) / 2.0, 6),
        "lon": round((min_lon + max_lon) / 2.0, 6),
    }


def _wrap_lon(lon: float) -> float:
    return ((lon + 180.0) % 360.0) - 180.0


def neighbors(geohash: str) -> list[str]:
    """Return the 8 adjacent GeoHash cells (N, NE, E, SE, S, SW, W, NW)."""
    min_lat, max_lat, min_lon, max_lon = decode_bbox(geohash)
    lat_step = max_lat - min_lat
    lon_step = max_lon - min_lon
    center_lat = (min_lat + max_lat) / 2.0
    center_lon = (min_lon + max_lon) / 2.0
    precision = len(geohash)

    offsets = (
        (1, 0),    # N
        (1, 1),    # NE
        (0, 1),    # E
        (-1, 1),   # SE
        (-1, 0),   # S
        (-1, -1),  # SW
        (0, -1),   # W
        (1, -1),   # NW
    )

    result: list[str] = []
    for dlat, dlon in offsets:
        n_lat = max(-89.999999, min(89.999999, center_lat + dlat * lat_step))
        n_lon = _wrap_lon(center_lon + dlon * lon_step)
        result.append(encode(n_lat, n_lon, precision=precision))
    return result


def estimate_km_marker(lat: float, lon: float, corridor_id: str) -> float:
    """Compute approximate highway kilometer marker from corridor origin."""
    origin_lat, origin_lon = CORRIDOR_ORIGINS.get(corridor_id, (28.4744, 77.5040))
    r_km = 6371.0
    phi1 = math.radians(origin_lat)
    phi2 = math.radians(lat)
    dphi = math.radians(lat - origin_lat)
    dlambda = math.radians(lon - origin_lon)

    a = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    )
    distance_km = 2.0 * r_km * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return round(distance_km, 1)
