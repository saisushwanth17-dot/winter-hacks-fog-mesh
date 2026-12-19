"use strict";

const crypto = require("node:crypto");
const { SSMClient, GetParameterCommand } = require("@aws-sdk/client-ssm");
const webPush = require("web-push");

const { ConfigurationError } = require("./errors");
const logger = require("./logger");

const CACHE_TTL_MS = 5 * 60 * 1000;
const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

let cachedPrivateKey = null;
let mockKeyPair = null;

function clearCredentialCache() {
  cachedPrivateKey = null;
  mockKeyPair = null;
}

function decodeBase64UrlLength(raw, expectedBytes, label) {
  if (typeof raw !== "string" || !raw.trim() || !BASE64URL_RE.test(raw.trim())) {
    throw new ConfigurationError(`Invalid ${label} encoding`);
  }
  const normalized = raw.trim().replace(/-/g, "+").replace(/_/g, "/");
  const buf = Buffer.from(normalized, "base64");
  if (buf.length !== expectedBytes) {
    throw new ConfigurationError(`Invalid ${label} byte length`);
  }
  return raw.trim();
}

function validateVapidSubject(subject) {
  if (typeof subject !== "string") {
    throw new ConfigurationError("Invalid VAPID_SUBJECT");
  }
  const trimmed = subject.trim();
  if (!trimmed.startsWith("mailto:") && !trimmed.startsWith("https://")) {
    throw new ConfigurationError("VAPID_SUBJECT must start with mailto: or https://");
  }
  return trimmed;
}

function getOrGenerateMockVapidKeys() {
  if (!mockKeyPair) {
    mockKeyPair = webPush.generateVAPIDKeys();
  }
  return mockKeyPair;
}

async function getVapidCredentials(config, options = {}) {
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const subject = validateVapidSubject(config.vapidSubject);

  if (config.mockWebPush) {
    const ephemeral = getOrGenerateMockVapidKeys();
    const publicKey = config.vapidPublicKey
      ? decodeBase64UrlLength(config.vapidPublicKey, 65, "VAPID_PUBLIC_KEY")
      : ephemeral.publicKey;
    const privateKey = config.vapidPublicKey ? ephemeral.privateKey : ephemeral.privateKey;
    return {
      publicKey,
      privateKey,
      subject,
      source: "MOCK_EPHEMERAL",
    };
  }

  if (!config.vapidPublicKey) {
    throw new ConfigurationError("VAPID_PUBLIC_KEY is not configured");
  }
  const publicKey = decodeBase64UrlLength(config.vapidPublicKey, 65, "VAPID_PUBLIC_KEY");

  if (!config.vapidPrivateKeyParameter) {
    throw new ConfigurationError("VAPID_PRIVATE_KEY_PARAMETER is not configured");
  }

  if (
    cachedPrivateKey &&
    cachedPrivateKey.paramName === config.vapidPrivateKeyParameter &&
    cachedPrivateKey.expiresAtMs > nowMs
  ) {
    return {
      publicKey,
      privateKey: cachedPrivateKey.value,
      subject,
      source: "SSM_CACHE",
    };
  }

  const ssm = options.ssmClient || new SSMClient({});
  let resp;
  try {
    resp = await ssm.send(
      new GetParameterCommand({
        Name: config.vapidPrivateKeyParameter,
        WithDecryption: true,
      })
    );
  } catch (err) {
    logger.error({
      event: "vapid_ssm_retrieval_failed",
      parameterName: config.vapidPrivateKeyParameter,
      errorName: err && err.name ? err.name : "SSMError",
    });
    throw new ConfigurationError("Unable to retrieve VAPID private key from SSM");
  }

  const rawPrivate = resp && resp.Parameter && resp.Parameter.Value;
  const privateKey = decodeBase64UrlLength(rawPrivate, 32, "VAPID private key");

  // Verify public/private keypair match using ECDH P-256 derivation
  try {
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(privateKey.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
    const derivedPub = ecdh.getPublicKey("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const cleanExpectedPub = publicKey.replace(/=+$/g, "");
    if (derivedPub !== cleanExpectedPub) {
      throw new ConfigurationError("VAPID public and private keys do not match");
    }
  } catch (err) {
    if (err instanceof ConfigurationError) throw err;
    throw new ConfigurationError("Invalid VAPID ECDSA keypair");
  }

  cachedPrivateKey = {
    paramName: config.vapidPrivateKeyParameter,
    value: privateKey,
    expiresAtMs: nowMs + CACHE_TTL_MS,
  };

  return {
    publicKey,
    privateKey,
    subject,
    source: "SSM_LIVE",
  };
}

module.exports = {
  CACHE_TTL_MS,
  clearCredentialCache,
  validateVapidSubject,
  getVapidCredentials,
};
