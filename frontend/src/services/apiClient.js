/**
 * ZeroVis Backend API Client
 * Connects to either local FastAPI dev server (http://localhost:8000) or
 * live AWS API Gateway URL via VITE_API_BASE_URL.
 */

const rawBaseUrl = import.meta.env?.VITE_API_BASE_URL || "http://localhost:8000";
export const API_BASE_URL = String(rawBaseUrl).replace(/\/+$/, "");

async function requestJson(path, options = {}, timeoutMs = 6000) {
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
      throw error;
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

export function requestVoiceAlert({
  corridorId = "yamuna-expressway",
  geohash,
  state,
  language = "hi-IN",
  distanceMeters = 400,
  recommendedSpeedKmph = 25,
}) {
  return requestJson(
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
      }),
    },
    8000
  );
}
