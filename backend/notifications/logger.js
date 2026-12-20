"use strict";

const SENSITIVE_KEYS = new Set([
  "endpoint",
  "p256dh",
  "auth",
  "keys",
  "managementtoken",
  "managementcredentialhash",
  "vapidprivatekey",
  "privatekey",
  "resetauthtoken",
  "telemetryingesttoken",
  "authorization",
  "x-subscription-token",
  "x-reset-token",
  "x-telemetry-ingest-token",
]);

function sanitizeValue(value, depth = 0) {
  if (depth > 6) {
    return "[TRUNCATED]";
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    if (
      value.startsWith("https://fcm.") ||
      value.startsWith("https://updates.push.") ||
      value.includes(".notify.windows.com") ||
      value.includes(".push.apple.com") ||
      value.startsWith("Bearer ")
    ) {
      return "[REDACTED]";
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function emit(level, payload) {
  const entry = {
    level,
    timestamp: new Date().toISOString(),
    ...sanitizeValue(payload),
  };
  const line = JSON.stringify(entry);
  if (level === "ERROR") {
    console.error(line);
  } else {
    console.log(line);
  }
  return entry;
}

module.exports = {
  info: (payload) => emit("INFO", payload),
  warn: (payload) => emit("WARN", payload),
  error: (payload) => emit("ERROR", payload),
  sanitizeValue,
};
