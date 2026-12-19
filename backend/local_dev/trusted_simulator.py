"""Operator-controlled trusted synthetic telemetry simulator for local/staging E2E verification.

Generates synthetic TelemetryRequest inputs and submits them with the server-side
X-Telemetry-Ingest-Token header. Never duplicates consensus logic, never embeds
credentials in frontend bundles, and defaults strictly to loopback targets.
"""

from __future__ import annotations

import argparse
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional

from backend.shared.constants import DEFAULT_CORRIDOR_ID

DEFAULT_SIMULATOR_COORDS: dict[str, tuple[float, float]] = {
    "yamuna-expressway": (28.2145, 77.5621),
    "agra-lucknow": (27.0812, 78.6420),
    "nh-44": (29.1042, 77.0185),
}

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def assert_safe_target_url(base_url: str, allow_remote: bool = False) -> str:
    parsed = urllib.parse.urlparse(base_url.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError(f"Invalid target base URL: {base_url}")
    if not allow_remote and parsed.hostname.lower() not in LOOPBACK_HOSTS:
        raise ValueError(
            f"Refusing non-loopback simulator target '{parsed.hostname}' without allow_remote=True."
        )
    if parsed.scheme != "https" and parsed.hostname.lower() not in LOOPBACK_HOSTS:
        raise ValueError("Remote simulator targets must use HTTPS.")
    return base_url.rstrip("/")


def build_scenario_pings(
    scenario: str,
    *,
    corridor_id: str = DEFAULT_CORRIDOR_ID,
    base_ts_ms: Optional[int] = None,
) -> list[dict[str, Any]]:
    """Build deterministic synthetic TelemetryRequest payloads (no consensus logic)."""
    now_ms = base_ts_ms if base_ts_ms is not None else int(time.time() * 1000)
    lat, lon = DEFAULT_SIMULATOR_COORDS.get(
        corridor_id, DEFAULT_SIMULATOR_COORDS[DEFAULT_CORRIDOR_ID]
    )

    def _ping(
        vid: str,
        offset_ms: int,
        speed: float,
        prev_speed: float,
        visibility: float,
    ) -> dict[str, Any]:
        return {
            "vehicleId": vid,
            "corridorId": corridor_id,
            "lat": lat,
            "lon": lon,
            "speedKmph": speed,
            "prevSpeedKmph": prev_speed,
            "visibilityScore": visibility,
            "timestampMs": now_ms + offset_ms,
        }

    key = scenario.strip().lower()
    if key == "suppression":
        return [_ping("SIM-PARKED-01", 0, speed=0.0, prev_speed=0.0, visibility=0.0)]
    if key == "clear":
        return [
            _ping("SIM-CLEAR-01", 0, speed=88.0, prev_speed=90.0, visibility=0.95),
            _ping("SIM-CLEAR-02", 100, speed=85.0, prev_speed=88.0, visibility=0.92),
            _ping("SIM-CLEAR-03", 200, speed=90.0, prev_speed=90.0, visibility=0.96),
        ]
    if key == "patchy":
        return [
            _ping("SIM-PATCHY-01", 0, speed=25.0, prev_speed=75.0, visibility=0.22),
            _ping("SIM-PATCHY-02", 250, speed=22.0, prev_speed=72.0, visibility=0.20),
        ]
    if key == "pileup":
        return [
            _ping("SIM-FOG-01", 0, speed=12.0, prev_speed=85.0, visibility=0.08),
            _ping("SIM-FOG-02", 200, speed=10.0, prev_speed=88.0, visibility=0.06),
            _ping("SIM-FOG-03", 400, speed=8.0, prev_speed=90.0, visibility=0.05),
        ]
    if key == "steady":
        return [_ping("SIM-FOG-04", 600, speed=9.0, prev_speed=86.0, visibility=0.06)]
    if key == "mixed_public_then_trusted":
        return [
            _ping("SIM-FOG-01", 0, speed=12.0, prev_speed=85.0, visibility=0.08),
            _ping("SIM-FOG-02", 200, speed=10.0, prev_speed=88.0, visibility=0.06),
        ]

    raise ValueError(
        f"Unsupported scenario '{scenario}'. Choose from: suppression, clear, patchy, pileup, steady."
    )


def _default_http_post(
    url: str, body: dict[str, Any], headers: dict[str, str], timeout_sec: float = 5.0
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(body).encode("utf-8") if body else b"{}"
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/json", **headers},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = {"error": raw}
        return err.code, parsed


def run_trusted_scenario(
    scenario: str,
    *,
    base_url: str = "http://127.0.0.1:8000",
    corridor_id: str = DEFAULT_CORRIDOR_ID,
    ingest_token: str = "",
    reset_token: str = "",
    public_untrusted: bool = False,
    allow_remote: bool = False,
    base_ts_ms: Optional[int] = None,
    post_fn: Optional[
        Callable[[str, dict[str, Any], dict[str, str]], tuple[int, dict[str, Any]]]
    ] = None,
) -> list[dict[str, Any]]:
    """Execute one explicit operator-triggered telemetry or reset scenario."""
    safe_base = assert_safe_target_url(base_url, allow_remote=allow_remote)
    sender = post_fn or _default_http_post
    key = scenario.strip().lower()

    if key == "reset":
        headers = {"X-Reset-Token": reset_token} if reset_token else {}
        status, data = sender(
            f"{safe_base}/corridor/{urllib.parse.quote(corridor_id, safe='')}/reset",
            {},
            headers,
        )
        return [{"status": status, "response": data}]

    headers: dict[str, str] = {}
    if not public_untrusted and ingest_token:
        headers["X-Telemetry-Ingest-Token"] = ingest_token

    pings = build_scenario_pings(
        key, corridor_id=corridor_id, base_ts_ms=base_ts_ms
    )
    results: list[dict[str, Any]] = []
    for ping in pings:
        status, data = sender(f"{safe_base}/telemetry", ping, headers)
        results.append({"status": status, "vehicleId": ping["vehicleId"], "response": data})
    return results


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="ZeroVis Operator-Controlled Trusted Synthetic Telemetry Simulator"
    )
    parser.add_argument(
        "--scenario",
        required=True,
        choices=["suppression", "clear", "patchy", "pileup", "steady", "reset"],
    )
    parser.add_argument("--corridor", default=DEFAULT_CORRIDOR_ID)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument(
        "--ingest-token",
        default=os.environ.get("TELEMETRY_INGEST_TOKEN", ""),
    )
    parser.add_argument(
        "--reset-token",
        default=os.environ.get("RESET_AUTH_TOKEN", ""),
    )
    parser.add_argument("--public-untrusted", action="store_true")
    parser.add_argument("--allow-remote", action="store_true")

    args = parser.parse_args(argv)
    output = run_trusted_scenario(
        args.scenario,
        base_url=args.base_url,
        corridor_id=args.corridor,
        ingest_token=args.ingest_token,
        reset_token=args.reset_token,
        public_untrusted=args.public_untrusted,
        allow_remote=args.allow_remote,
    )
    print(json.dumps(output, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
