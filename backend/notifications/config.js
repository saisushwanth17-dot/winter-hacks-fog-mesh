"use strict";

const { ConfigurationError } = require("./errors");

const SUPPORTED_CORRIDORS = Object.freeze([
  "yamuna-expressway",
  "agra-lucknow",
  "nh-44",
]);

const CORRIDOR_LABELS = Object.freeze({
  "yamuna-expressway": {
    "en-IN": "Yamuna Expressway",
    "hi-IN": "यमुना एक्सप्रेसवे",
  },
  "agra-lucknow": {
    "en-IN": "Agra-Lucknow Expressway",
    "hi-IN": "आगरा-लखनऊ एक्सप्रेसवे",
  },
  "nh-44": {
    "en-IN": "NH-44",
    "hi-IN": "एनएच-44",
  },
});

const SUPPORTED_LANGUAGES = Object.freeze(["en-IN", "hi-IN"]);
const SUPPORTED_SEVERITIES = Object.freeze(["PATCHY_FOG", "PILEUP_RISK"]);
const SEVERITY_RANK = Object.freeze({
  CLEAR: 0,
  PATCHY_FOG: 1,
  PILEUP_RISK: 2,
});

const HAZARD_EVENT_SCHEMA_VERSION = "1.0";
const HAZARD_EVENT_TYPE = "HAZARD_STATE_CHANGED";
const LIFECYCLE_SK = "META#LIFECYCLE";
const MAX_PAYLOAD_BYTES = 2048;
const MAX_SUBSCRIPTION_BODY_BYTES = 8192;

function parseBoundedInt(raw, fallback, { name, min, max }) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new ConfigurationError(`Invalid integer configuration for ${name}`);
  }
  return num;
}

function parseBoolean(raw, fallback = false) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new ConfigurationError("Invalid boolean configuration flag");
}

function loadConfig(env = process.env) {
  const notificationsEnabled = parseBoolean(env.NOTIFICATIONS_ENABLED, false);
  const mockWebPush = parseBoolean(env.MOCK_WEBPUSH, false);
  const eventLifetimeSec = parseBoundedInt(
    env.NOTIFICATION_EVENT_LIFETIME_SEC,
    180,
    { name: "NOTIFICATION_EVENT_LIFETIME_SEC", min: 30, max: 600 }
  );
  const cooldownSec = parseBoundedInt(env.NOTIFICATION_COOLDOWN_SEC, 120, {
    name: "NOTIFICATION_COOLDOWN_SEC",
    min: 10,
    max: 900,
  });
  const subscriptionTtlDays = parseBoundedInt(env.SUBSCRIPTION_TTL_DAYS, 7, {
    name: "SUBSCRIPTION_TTL_DAYS",
    min: 1,
    max: 30,
  });
  const leaseDurationMs = parseBoundedInt(env.LEASE_DURATION_MS, 30000, {
    name: "LEASE_DURATION_MS",
    min: 5000,
    max: 120000,
  });
  const maxSubscribersPerBatch = parseBoundedInt(
    env.MAX_SUBSCRIBERS_PER_BATCH,
    100,
    { name: "MAX_SUBSCRIBERS_PER_BATCH", min: 1, max: 500 }
  );
  const deliveryConcurrency = parseBoundedInt(env.DELIVERY_CONCURRENCY, 10, {
    name: "DELIVERY_CONCURRENCY",
    min: 1,
    max: 25,
  });
  const maxDeliveryAttempts = parseBoundedInt(env.MAX_DELIVERY_ATTEMPTS, 3, {
    name: "MAX_DELIVERY_ATTEMPTS",
    min: 1,
    max: 5,
  });
  const webPushTimeoutMs = parseBoundedInt(env.WEBPUSH_TIMEOUT_MS, 3000, {
    name: "WEBPUSH_TIMEOUT_MS",
    min: 500,
    max: 10000,
  });

  return Object.freeze({
    notificationsEnabled,
    mockWebPush,
    pushSubscriptionsTableName:
      String(env.PUSH_SUBSCRIPTIONS_TABLE_NAME || "PushSubscriptions").trim(),
    deliveryRecordsTableName: String(
      env.NOTIFICATION_DELIVERY_RECORDS_TABLE_NAME || "NotificationDeliveryRecords"
    ).trim(),
    segmentTableName: String(
      env.SEGMENT_TABLE_NAME || "CorridorSegmentState"
    ).trim(),
    vapidPrivateKeyParameter: String(
      env.VAPID_PRIVATE_KEY_PARAMETER || "/zerovis/notifications/vapid-private-key"
    ).trim(),
    vapidPublicKey: String(env.VAPID_PUBLIC_KEY || "").trim(),
    vapidSubject: String(
      env.VAPID_SUBJECT || "mailto:impact-titans@example.com"
    ).trim(),
    allowedCorsOrigin: String(
      env.ALLOWED_CORS_ORIGIN || "http://localhost:5173"
    ).trim(),
    allowLocalhostCors: parseBoolean(env.ALLOW_LOCALHOST_CORS, false),
    eventLifetimeSec,
    cooldownSec,
    subscriptionTtlDays,
    leaseDurationMs,
    maxSubscribersPerBatch,
    deliveryConcurrency,
    maxDeliveryAttempts,
    webPushTimeoutMs,
  });
}

module.exports = {
  SUPPORTED_CORRIDORS,
  CORRIDOR_LABELS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_SEVERITIES,
  SEVERITY_RANK,
  HAZARD_EVENT_SCHEMA_VERSION,
  HAZARD_EVENT_TYPE,
  LIFECYCLE_SK,
  MAX_PAYLOAD_BYTES,
  MAX_SUBSCRIPTION_BODY_BYTES,
  loadConfig,
};
