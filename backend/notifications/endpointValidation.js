"use strict";

const dns = require("node:dns").promises;
const net = require("node:net");

const {
  MAX_SUBSCRIPTION_BODY_BYTES,
  SUPPORTED_CORRIDORS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_SEVERITIES,
} = require("./config");
const { ValidationError } = require("./errors");

const MAX_ENDPOINT_LENGTH = 2048;
const ALLOWED_EXACT_HOSTS = new Set([
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
]);
const ALLOWED_SUBDOMAIN_SUFFIXES = [".notify.windows.com", ".push.apple.com"];
const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

const CREATE_ALLOWED_FIELDS = new Set([
  "corridorId",
  "minSeverity",
  "language",
  "subscription",
]);
const SUB_ALLOWED_FIELDS = new Set(["endpoint", "keys"]);
const KEY_ALLOWED_FIELDS = new Set(["p256dh", "auth"]);
const PATCH_ALLOWED_FIELDS = new Set([
  "corridorId",
  "minSeverity",
  "language",
  "enabled",
  "renew",
  "subscription",
]);

function assertAllowedFields(obj, allowedSet, label) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new ValidationError(`${label} must be a JSON object.`);
  }
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      throw new ValidationError(`Unexpected field in ${label}: ${key}`);
    }
  }
}

function isPrivateOrDisallowedIp(ip) {
  if (!ip) return true;
  const cleaned = ip.toLowerCase();
  if (cleaned === "::1" || cleaned === "::" || cleaned.startsWith("::ffff:")) {
    const v4 = cleaned.startsWith("::ffff:") ? cleaned.slice(7) : null;
    if (!v4) return true;
    return isPrivateOrDisallowedIp(v4);
  }
  if (cleaned.startsWith("fe80:") || cleaned.startsWith("fc") || cleaned.startsWith("fd")) {
    return true;
  }
  const parts = cleaned.split(".");
  if (parts.length !== 4) {
    return cleaned.includes(":");
  }
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isAllowedPushHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  if (!host || host.endsWith(".") || net.isIP(host) !== 0) {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return false;
  }
  if (ALLOWED_EXACT_HOSTS.has(host)) {
    return true;
  }
  for (const suffix of ALLOWED_SUBDOMAIN_SUFFIXES) {
    if (host.endsWith(suffix) && host.length > suffix.length + 1) {
      const prefix = host.slice(0, host.length - suffix.length);
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(prefix)) {
        return true;
      }
    }
  }
  return false;
}

function validatePushEndpoint(rawEndpoint) {
  if (typeof rawEndpoint !== "string") {
    throw new ValidationError("subscription.endpoint must be a non-empty string.");
  }
  const endpoint = rawEndpoint.trim();
  if (!endpoint || endpoint.length > MAX_ENDPOINT_LENGTH) {
    throw new ValidationError(
      `subscription.endpoint must be 1-${MAX_ENDPOINT_LENGTH} characters.`
    );
  }
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new ValidationError("subscription.endpoint is not a valid URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new ValidationError("subscription.endpoint must use https://.");
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError("subscription.endpoint must not include credentials.");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new ValidationError("subscription.endpoint must not specify non-443 ports.");
  }
  if (parsed.pathname.length < 2) {
    throw new ValidationError("subscription.endpoint must include a push path.");
  }
  if (!isAllowedPushHostname(parsed.hostname)) {
    throw new ValidationError(
      "subscription.endpoint host is not an allowlisted browser push service."
    );
  }
  return parsed.toString();
}

async function verifyEndpointDnsPublic(endpoint, lookupFn = dns.lookup) {
  const parsed = new URL(endpoint);
  if (net.isIP(parsed.hostname) !== 0 || !isAllowedPushHostname(parsed.hostname)) {
    throw new ValidationError("Unsupported or non-public push endpoint host.");
  }
  const records = await lookupFn(parsed.hostname, { all: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new ValidationError("Push endpoint host did not resolve.");
  }
  for (const rec of records) {
    if (isPrivateOrDisallowedIp(rec.address)) {
      throw new ValidationError("Push endpoint resolved to a disallowed IP range.");
    }
  }
  return true;
}

function decodeBase64Url(value, fieldName) {
  if (typeof value !== "string" || !value.trim() || !BASE64URL_RE.test(value.trim())) {
    throw new ValidationError(`${fieldName} must be valid base64url.`);
  }
  const normalized = value.trim().replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(normalized, "base64");
}

function validatePushKeys(keys) {
  assertAllowedFields(keys, KEY_ALLOWED_FIELDS, "subscription.keys");
  const p256dhRaw = typeof keys.p256dh === "string" ? keys.p256dh.trim() : "";
  const authRaw = typeof keys.auth === "string" ? keys.auth.trim() : "";

  const p256dhBuf = decodeBase64Url(p256dhRaw, "subscription.keys.p256dh");
  if (p256dhBuf.length !== 65) {
    throw new ValidationError(
      "subscription.keys.p256dh must decode to a 65-byte P-256 public key."
    );
  }
  const authBuf = decodeBase64Url(authRaw, "subscription.keys.auth");
  if (authBuf.length !== 16) {
    throw new ValidationError(
      "subscription.keys.auth must decode to a 16-byte authentication secret."
    );
  }
  return { p256dh: p256dhRaw, auth: authRaw };
}

function validatePushSubscriptionObject(subscription) {
  assertAllowedFields(subscription, SUB_ALLOWED_FIELDS, "subscription");
  const endpoint = validatePushEndpoint(subscription.endpoint);
  const keys = validatePushKeys(subscription.keys);
  return { endpoint, keys };
}

function validateCorridorPreference(corridorId) {
  if (typeof corridorId !== "string" || !SUPPORTED_CORRIDORS.includes(corridorId.trim())) {
    throw new ValidationError("Unsupported corridorId.");
  }
  return corridorId.trim();
}

function validateLanguagePreference(language) {
  const chosen = language === undefined ? "en-IN" : language;
  if (typeof chosen !== "string" || !SUPPORTED_LANGUAGES.includes(chosen.trim())) {
    throw new ValidationError("Unsupported language.");
  }
  return chosen.trim();
}

function validateSeverityPreference(minSeverity) {
  const chosen = minSeverity === undefined ? "PATCHY_FOG" : minSeverity;
  if (typeof chosen !== "string" || !SUPPORTED_SEVERITIES.includes(chosen.trim())) {
    throw new ValidationError("Unsupported minSeverity.");
  }
  return chosen.trim();
}

function validateSubscriptionCreatePayload(body) {
  assertAllowedFields(body, CREATE_ALLOWED_FIELDS, "request body");
  const corridorId = validateCorridorPreference(body.corridorId);
  const language = validateLanguagePreference(body.language);
  const minSeverity = validateSeverityPreference(body.minSeverity);
  const subscription = validatePushSubscriptionObject(body.subscription);
  return { corridorId, language, minSeverity, subscription };
}

function validateSubscriptionPatchPayload(body) {
  assertAllowedFields(body, PATCH_ALLOWED_FIELDS, "patch body");
  const updates = {};
  if (body.corridorId !== undefined) {
    updates.corridorId = validateCorridorPreference(body.corridorId);
  }
  if (body.language !== undefined) {
    updates.language = validateLanguagePreference(body.language);
  }
  if (body.minSeverity !== undefined) {
    updates.minSeverity = validateSeverityPreference(body.minSeverity);
  }
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") {
      throw new ValidationError("enabled must be a boolean.");
    }
    updates.enabled = body.enabled;
  }
  if (body.renew !== undefined) {
    if (typeof body.renew !== "boolean") {
      throw new ValidationError("renew must be a boolean.");
    }
    updates.renew = body.renew;
  }
  if (body.subscription !== undefined) {
    updates.subscription = validatePushSubscriptionObject(body.subscription);
  }
  if (Object.keys(updates).length === 0) {
    throw new ValidationError("At least one updatable field is required.");
  }
  return updates;
}

function parseValidatedJsonBody(event) {
  const rawBody = event && event.body;
  if (rawBody === undefined || rawBody === null) {
    throw new ValidationError("Request body is required.");
  }
  let text;
  if (typeof rawBody === "object" && !Array.isArray(rawBody)) {
    text = JSON.stringify(rawBody);
  } else if (typeof rawBody === "string") {
    text = rawBody;
  } else {
    throw new ValidationError("Request body must be JSON.");
  }

  if (Buffer.byteLength(text, "utf8") > MAX_SUBSCRIPTION_BODY_BYTES) {
    throw new ValidationError(
      `Request body exceeds ${MAX_SUBSCRIPTION_BODY_BYTES} bytes.`
    );
  }

  if (event && event.isBase64Encoded && typeof rawBody === "string") {
    text = Buffer.from(rawBody, "base64").toString("utf8");
    if (Buffer.byteLength(text, "utf8") > MAX_SUBSCRIPTION_BODY_BYTES) {
      throw new ValidationError(
        `Request body exceeds ${MAX_SUBSCRIPTION_BODY_BYTES} bytes.`
      );
    }
  }

  if (!text.trim()) {
    throw new ValidationError("Request body cannot be empty.");
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ValidationError("Invalid JSON body.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ValidationError("JSON payload must be an object.");
  }
  return parsed;
}

module.exports = {
  MAX_ENDPOINT_LENGTH,
  isPrivateOrDisallowedIp,
  isAllowedPushHostname,
  validatePushEndpoint,
  verifyEndpointDnsPublic,
  validatePushKeys,
  validatePushSubscriptionObject,
  validateCorridorPreference,
  validateLanguagePreference,
  validateSeverityPreference,
  validateSubscriptionCreatePayload,
  validateSubscriptionPatchPayload,
  parseValidatedJsonBody,
};
