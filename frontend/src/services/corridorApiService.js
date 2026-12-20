/**
 * ZeroVis Corridor REST API Client
 * ---------------------------------------------------------------------------
 * Preserves the four backend API contracts without inventing response schemas
 * or silently falling back to simulated telemetry on failure:
 *   - POST /telemetry
 *   - GET  /corridor/{corridorId}/state
 *   - POST /voice/alert
 *   - POST /corridor/{corridorId}/reset
 *
 * Configured via VITE_API_BASE_URL.
 */

const DEFAULT_TIMEOUT_MS = 10000;

export class CorridorApiError extends Error {
  constructor(message, { code = "API_ERROR", status = null, details = null } = {}) {
    super(message);
    this.name = "CorridorApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function getApiBaseUrl() {
  const raw =
    typeof import.meta !== "undefined" && import.meta.env
      ? import.meta.env.VITE_API_BASE_URL
      : "";
  return typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
}

export function getDefaultCorridorId() {
  const raw =
    typeof import.meta !== "undefined" && import.meta.env
      ? import.meta.env.VITE_DEFAULT_CORRIDOR_ID
      : "";
  return typeof raw === "string" && raw.trim() ? raw.trim() : "yamuna-km42-44";
}

export function isApiConfigured() {
  return getApiBaseUrl().length > 0;
}

async function requestJson(path, { method = "GET", body, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) {
    throw new CorridorApiError(
      "VITE_API_BASE_URL is not configured. Set it in frontend/.env.local to connect to live backend services.",
      { code: "NOT_CONFIGURED" }
    );
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const finishedAt =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    const latencyMs = Math.max(0, Math.round(finishedAt - startedAt));

    const contentType = response.headers.get("content-type") || "";
    const isJson = contentType.includes("application/json");
    const parsed = isJson
      ? await response.json().catch(() => null)
      : await response.text().catch(() => null);

    if (!response.ok) {
      throw new CorridorApiError(
        `Backend returned HTTP ${response.status} for ${method} ${path}`,
        { code: "HTTP_ERROR", status: response.status, details: parsed }
      );
    }

    return { data: parsed, latencyMs, status: response.status };
  } catch (error) {
    if (error instanceof CorridorApiError) {
      throw error;
    }
    if (error?.name === "AbortError") {
      if (timedOut) {
        throw new CorridorApiError(
          `Request timed out after ${timeoutMs} ms (${method} ${path})`,
          { code: "TIMEOUT" }
        );
      }
      throw new CorridorApiError(`Request aborted (${method} ${path})`, {
        code: "ABORTED",
      });
    }
    throw new CorridorApiError(
      error?.message || `Network request failed (${method} ${path})`,
      { code: "NETWORK_ERROR" }
    );
  } finally {
    clearTimeout(timerId);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}

export function postTelemetry(telemetryPayload, options = {}) {
  return requestJson("/telemetry", {
    method: "POST",
    body: telemetryPayload,
    signal: options.signal,
  });
}

export function getCorridorState(corridorId, options = {}) {
  const id = encodeURIComponent(corridorId || getDefaultCorridorId());
  return requestJson(`/corridor/${id}/state`, {
    method: "GET",
    signal: options.signal,
  });
}

export function postVoiceAlert(alertPayload, options = {}) {
  return requestJson("/voice/alert", {
    method: "POST",
    body: alertPayload,
    signal: options.signal,
  });
}

export function resetCorridor(corridorId, options = {}) {
  const id = encodeURIComponent(corridorId || getDefaultCorridorId());
  return requestJson(`/corridor/${id}/reset`, {
    method: "POST",
    signal: options.signal,
  });
}
