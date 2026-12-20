"""Pure-Python Multi-Source Fog & Dew Intelligence Service.

Combines two free, zero-API-key atmospheric data sources with GeoHash vehicle consensus:
1. Open-Meteo (WMO weather_code 45/48, visibility, dew_point_2m, temperature_2m, cloud_cover_low)
2. NOAA Aviation Weather Center METAR API (live ground-station FG/BR/visibility/dewpoint)
"""

from __future__ import annotations

import json
import math
import time
import urllib.parse
import urllib.request
from typing import Any, Final

_CACHE_TTL_SEC: Final[int] = 300
_WEATHER_CACHE: dict[tuple[float, float], tuple[float, dict[str, Any]]] = {}

OPEN_METEO_URL: Final[str] = "https://api.open-meteo.com/v1/forecast"
NOAA_METAR_URL: Final[str] = "https://aviationweather.gov/api/data/metar"

# Nearest Indian ICAO METAR ground stations covering North, South, West & East corridors
INDIA_METAR_STATIONS: Final[tuple[tuple[str, float, float, str], ...]] = (
    ("VIDP", 28.5562, 77.1000, "Delhi IGI"),
    ("VIAG", 27.1558, 77.9609, "Agra Kheria"),
    ("VILK", 26.7606, 80.8893, "Lucknow Amausi"),
    ("VICG", 30.6735, 76.7885, "Chandigarh / Ambala"),
    ("VOMM", 12.9941, 80.1709, "Chennai Meenambakkam"),
    ("VOMD", 9.8345, 78.0934, "Madurai"),
    ("VOCI", 10.1520, 76.4019, "Kochi Nedumbassery"),
    ("VOTV", 8.4821, 76.9201, "Thiruvananthapuram"),
    ("VOBL", 13.1986, 77.7066, "Bengaluru KIA"),
    ("VOHY", 17.2403, 78.4294, "Hyderabad RGIA"),
    ("VABB", 19.0896, 72.8656, "Mumbai CSIA"),
    ("VECC", 22.6547, 88.4467, "Kolkata Netaji"),
)


def _nearest_icao(lat: float, lon: float) -> tuple[str, str]:
    best_id, best_name = "VIDP", "Delhi IGI"
    best_d = math.inf
    for icao, s_lat, s_lon, name in INDIA_METAR_STATIONS:
        d = (lat - s_lat) ** 2 + (lon - s_lon) ** 2
        if d < best_d:
            best_d = d
            best_id, best_name = icao, name
    return best_id, best_name


def classify_satellite_fog(
    *,
    visibility_m: float,
    temp_c: float,
    dew_point_c: float,
    humidity_pct: float,
    low_cloud_pct: float,
    weather_code: int = 0,
) -> tuple[str, float, str]:
    """Classify fog risk from Open-Meteo WMO code, visibility, and dew-point spread."""
    dew_spread_c = round(temp_c - dew_point_c, 2)
    is_wmo_fog = weather_code in (45, 48)

    if is_wmo_fog or visibility_m <= 250.0 or (
        dew_spread_c <= 1.2 and humidity_pct >= 92.0 and low_cloud_pct >= 50.0
    ):
        return (
            "DENSE_FOG_ADVISORY",
            0.58,
            f"WMO/Satellite fog detected (code {weather_code}, {round(visibility_m)}m vis, dew spread {dew_spread_c}°C).",
        )

    if visibility_m <= 1000.0 or (dew_spread_c <= 2.5 and humidity_pct >= 85.0):
        return (
            "PATCHY_FOG",
            0.35,
            f"Patchy mist/fog conditions ({round(visibility_m)}m vis, dew spread {dew_spread_c}°C).",
        )

    return (
        "CLEAR",
        0.0,
        "Atmospheric visibility & dew-point spread nominal.",
    )


def _fetch_noaa_metar(lat: float, lon: float, timeout_sec: float = 2.5) -> dict[str, Any]:
    icao, station_name = _nearest_icao(lat, lon)
    url = f"{NOAA_METAR_URL}?{urllib.parse.urlencode({'ids': icao, 'format': 'json'})}"
    try:
        req = urllib.request.Request(
            url, headers={"User-Agent": "ZeroVis-FogMesh/1.0"}
        )
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            rows = json.loads(resp.read().decode("utf-8"))
        if not isinstance(rows, list) or not rows:
            raise ValueError("Empty METAR response")
        obs = rows[0]
        wx = str(obs.get("wxString") or "CLR").strip()
        vis_raw = obs.get("visib")
        vis_m = round(float(vis_raw) * 1609.34) if vis_raw is not None else None
        has_fog = "FG" in wx.upper()
        has_mist = "BR" in wx.upper() or "HZ" in wx.upper() or (vis_m is not None and vis_m <= 1200)
        metar_score = 0.6 if has_fog else 0.35 if has_mist else 0.0
        return {
            "source": "noaa-awc-metar",
            "available": True,
            "stationIcao": icao,
            "stationName": station_name,
            "wxString": wx,
            "visibilityMeters": vis_m,
            "tempC": obs.get("temp"),
            "dewPointC": obs.get("dewp"),
            "metarScore": metar_score,
            "rawOb": obs.get("rawOb"),
        }
    except Exception as exc:
        return {
            "source": "noaa-awc-metar",
            "available": False,
            "stationIcao": icao,
            "stationName": station_name,
            "wxString": "UNAVAILABLE",
            "metarScore": 0.0,
            "error": str(exc),
        }


def fetch_satellite_fog_weather(
    lat: float,
    lon: float,
    *,
    timeout_sec: float = 3.0,
) -> dict[str, Any]:
    """Fetch live Open-Meteo (WMO + visibility + dew) & NOAA METAR ground-station fog data."""
    cache_key = (round(float(lat), 2), round(float(lon), 2))
    now_sec = time.time()
    cached = _WEATHER_CACHE.get(cache_key)
    if cached and (now_sec - cached[0]) < _CACHE_TTL_SEC:
        return {**cached[1], "cached": True}

    params = urllib.parse.urlencode(
        {
            "latitude": cache_key[0],
            "longitude": cache_key[1],
            "current": "temperature_2m,relative_humidity_2m,dew_point_2m,visibility,cloud_cover_low,weather_code",
            "timezone": "auto",
        }
    )
    url = f"{OPEN_METEO_URL}?{params}"
    metar = _fetch_noaa_metar(cache_key[0], cache_key[1])

    try:
        req = urllib.request.Request(
            url,
            headers={"User-Agent": "ZeroVis-FogMesh/1.0"},
        )
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            payload = json.loads(resp.read().decode("utf-8"))

        current = payload.get("current") or {}
        visibility_m = float(current.get("visibility", 10000.0))
        temp_c = float(current.get("temperature_2m", 15.0))
        dew_point_c = float(current.get("dew_point_2m", 10.0))
        humidity_pct = float(current.get("relative_humidity_2m", 60.0))
        low_cloud_pct = float(current.get("cloud_cover_low", 0.0))
        weather_code = int(current.get("weather_code", 0))

        fog_risk, prior_score, advisory = classify_satellite_fog(
            visibility_m=visibility_m,
            temp_c=temp_c,
            dew_point_c=dew_point_c,
            humidity_pct=humidity_pct,
            low_cloud_pct=low_cloud_pct,
            weather_code=weather_code,
        )

        # Fuse Open-Meteo + NOAA METAR ground station into combined atmospheric danger score
        combined_atmo_score = round(
            min(1.0, max(prior_score, float(metar.get("metarScore", 0.0)))),
            3,
        )

        result: dict[str, Any] = {
            "source": "open-meteo+noaa-metar",
            "available": True,
            "lat": cache_key[0],
            "lon": cache_key[1],
            "weatherCode": weather_code,
            "visibilityMeters": round(visibility_m),
            "temperatureC": round(temp_c, 1),
            "dewPointC": round(dew_point_c, 1),
            "dewPointSpreadC": round(temp_c - dew_point_c, 2),
            "humidityPct": round(humidity_pct),
            "lowCloudPct": round(low_cloud_pct),
            "satelliteFogRisk": fog_risk,
            "satellitePriorScore": prior_score,
            "combinedAtmosphericScore": combined_atmo_score,
            "metar": metar,
            "advisory": advisory,
            "fetchedAtMs": int(now_sec * 1000),
            "cached": False,
        }
        _WEATHER_CACHE[cache_key] = (now_sec, result)
        return result
    except Exception as exc:
        return {
            "source": "open-meteo+noaa-metar",
            "available": False,
            "lat": cache_key[0],
            "lon": cache_key[1],
            "weatherCode": None,
            "visibilityMeters": None,
            "satelliteFogRisk": "CLEAR",
            "satellitePriorScore": 0.0,
            "combinedAtmosphericScore": float(metar.get("metarScore", 0.0)),
            "metar": metar,
            "advisory": "Atmospheric feed unavailable; relying on live vehicle consensus.",
            "error": str(exc),
            "fetchedAtMs": int(now_sec * 1000),
            "cached": False,
        }
