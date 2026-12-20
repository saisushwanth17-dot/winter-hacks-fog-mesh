/**
 * ZeroVis Backend API Client
 * Connects to either local FastAPI dev server (http://localhost:8000) or
 * live AWS API Gateway URL via VITE_API_BASE_URL.
 */

const rawBaseUrl = import.meta.env?.VITE_API_BASE_URL || "http://localhost:8000";
export const API_BASE_URL = String(rawBaseUrl).replace(/\/+$/, "");

async function requestJson(path, options = {}, timeoutMs = 6000, includeHeaders = false) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!response.ok) {
      const msg = data?.error || data?.detail || `HTTP ${response.status}`;
      const error = new Error(msg);
      error.status = response.status;
      error.code =
        data?.code ||
        response.headers.get("x-zerovis-polly-reason") ||
        null;
      throw error;
    }

    if (includeHeaders) {
      return { data, headers: response.headers };
    }
    return data;
  } finally {
    window.clearTimeout(timer);
  }
}

export function sendTelemetry(ping) {
  return requestJson(
    "/telemetry",
    {
      method: "POST",
      body: JSON.stringify(ping),
    },
    5000
  );
}

export function getCorridorState(corridorId = "yamuna-expressway") {
  return requestJson(`/corridor/${encodeURIComponent(corridorId)}/state`, {
    method: "GET",
  });
}

export async function getSatelliteWeather(lat = 28.2145, lon = 77.5621) {
  try {
    return await requestJson(
      `/corridor/weather?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`,
      { method: "GET" },
      4500
    );
  } catch {
    // Direct Open-Meteo fallback if backend proxy is unavailable
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,dew_point_2m,visibility,cloud_cover_low&timezone=auto`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("Weather unavailable");
    const data = await resp.json();
    const cur = data?.current || {};
    const vis = Number(cur.visibility ?? 10000);
    const spread = Number(cur.temperature_2m ?? 15) - Number(cur.dew_point_2m ?? 10);
    const risk =
      vis <= 250 || spread <= 1.2
        ? "DENSE_FOG_ADVISORY"
        : vis <= 1000 || spread <= 2.5
          ? "PATCHY_FOG"
          : "CLEAR";
    return {
      source: "open-meteo-direct",
      available: true,
      visibilityMeters: Math.round(vis),
      temperatureC: cur.temperature_2m,
      dewPointSpreadC: Math.round(spread * 10) / 10,
      humidityPct: cur.relative_humidity_2m,
      satelliteFogRisk: risk,
      advisory:
        risk === "CLEAR"
          ? "Satellite visibility nominal."
          : "Satellite fog advisory: low visibility conditions forecast.",
    };
  }
}

export function resetCorridor(corridorId = "yamuna-expressway", resetToken = "") {
  const headers = resetToken ? { "X-Reset-Token": resetToken } : {};
  return requestJson(
    `/corridor/${encodeURIComponent(corridorId)}/reset`,
    {
      method: "POST",
      headers,
    },
    5000
  );
}

export function getVoiceStatus() {
  return requestJson("/voice/status", { method: "GET" }, 3500);
}

export async function requestVoiceAlert({
  corridorId = "yamuna-expressway",
  geohash,
  state,
  language = "hi-IN",
  distanceMeters = 400,
  recommendedSpeedKmph = 25,
  locationName,
  timeOfDay,
  text,
}) {
  const { data, headers } = await requestJson(
    "/voice/alert",
    {
      method: "POST",
      body: JSON.stringify({
        corridorId,
        geohash,
        state,
        language,
        distanceMeters,
        recommendedSpeedKmph,
        ...(locationName ? { locationName } : {}),
        ...(timeOfDay ? { timeOfDay } : {}),
        ...(text ? { text } : {}),
      }),
    },
    10000,
    true
  );

  return {
    ...data,
    pollyMode: headers?.get?.("x-zerovis-polly-mode") || null,
    pollyReason: headers?.get?.("x-zerovis-polly-reason") || null,
  };
}
