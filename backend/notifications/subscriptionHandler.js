"use strict";

const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient } = require("@aws-sdk/lib-dynamodb");

const {
  HAZARD_EVENT_SCHEMA_VERSION,
  SUPPORTED_CORRIDORS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_SEVERITIES,
  loadConfig,
} = require("./config");
const {
  parseValidatedJsonBody,
  validateSubscriptionCreatePayload,
  validateSubscriptionPatchPayload,
} = require("./endpointValidation");
const {
  AppError,
  ServiceUnavailableError,
  ValidationError,
} = require("./errors");
const logger = require("./logger");
const {
  createSubscription,
  deleteSubscriptionWithAuth,
  getSubscriptionWithAuth,
  sanitizeSubscriptionMetadata,
  updateSubscriptionWithAuth,
} = require("./subscriptions");

const SUBSCRIPTION_ID_RE = /^[a-f0-9]{32}$/;

let defaultDdbDocClient = null;

function getDefaultDdbClient() {
  if (!defaultDdbDocClient) {
    const raw = new DynamoDBClient({});
    defaultDdbDocClient = DynamoDBDocumentClient.from(raw, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }
  return defaultDdbDocClient;
}

function buildCorsHeaders(config, requestOrigin = "") {
  const configuredOrigin = config.allowedCorsOrigin || "http://localhost:5173";
  const allowOrigin =
    config.allowLocalhostCors &&
    (requestOrigin === "http://localhost:5173" || requestOrigin === "http://127.0.0.1:5173")
      ? requestOrigin
      : configuredOrigin;
  return {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type,Authorization,X-Subscription-Token,X-Reset-Token,X-Telemetry-Ingest-Token",
  };
}

function jsonResponse(statusCode, payload, config, requestOrigin = "") {
  return {
    statusCode,
    headers: buildCorsHeaders(config, requestOrigin),
    body: JSON.stringify(payload),
  };
}

function extractMethod(event) {
  const httpMethod =
    event &&
    event.requestContext &&
    event.requestContext.http &&
    event.requestContext.http.method;
  return String(httpMethod || (event && event.httpMethod) || "GET").toUpperCase();
}

function extractPath(event) {
  return String((event && (event.rawPath || event.path)) || "");
}

function extractHeader(event, name) {
  const headers = (event && event.headers) || {};
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v !== undefined && v !== null) {
      return String(v).trim();
    }
  }
  return "";
}

function extractManagementToken(event) {
  const direct = extractHeader(event, "X-Subscription-Token");
  if (direct) return direct;
  const auth = extractHeader(event, "Authorization");
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return "";
}

function extractSubscriptionId(event) {
  const fromParams =
    event && event.pathParameters && event.pathParameters.subscriptionId;
  let id = fromParams ? String(fromParams).trim() : "";
  if (!id) {
    const cleanPath = extractPath(event).replace(/\/+$/, "");
    const parts = cleanPath.split("/");
    const idx = parts.indexOf("subscriptions");
    if (idx !== -1 && parts[idx + 1]) {
      id = parts[idx + 1].trim();
    }
  }
  if (!SUBSCRIPTION_ID_RE.test(id)) {
    throw new ValidationError("Invalid subscriptionId format.");
  }
  return id;
}

function buildConfigResponse(config) {
  const enabled = Boolean(config.notificationsEnabled);
  return {
    enabled,
    registrationAvailable: enabled && Boolean(config.vapidPublicKey || config.mockWebPush),
    vapidPublicKey: enabled ? config.vapidPublicKey || null : null,
    corridors: SUPPORTED_CORRIDORS,
    supportedLanguages: SUPPORTED_LANGUAGES,
    supportedSeverities: SUPPORTED_SEVERITIES,
    schemaVersion: HAZARD_EVENT_SCHEMA_VERSION,
    limits: {
      cooldownSec: config.cooldownSec,
      eventLifetimeSec: config.eventLifetimeSec,
      subscriptionTtlDays: config.subscriptionTtlDays,
    },
    simulation: true,
  };
}

async function handleSubscriptionEvent(event, context = null, deps = {}) {
  const config = deps.config || loadConfig();
  const reqOrigin = extractHeader(event, "Origin");
  const method = extractMethod(event);
  if (method === "OPTIONS") {
    return jsonResponse(200, { ok: true }, config, reqOrigin);
  }

  const path = extractPath(event).replace(/\/+$/, "");
  const ddb = deps.ddbClient || getDefaultDdbClient();
  const nowMs = typeof deps.nowMs === "number" ? deps.nowMs : Date.now();

  try {
    if (method === "GET" && path.endsWith("/notifications/config")) {
      return jsonResponse(200, buildConfigResponse(config), config, reqOrigin);
    }

    const isSubscriptionsRoot = path.endsWith("/notifications/subscriptions");
    const isSubscriptionItem = path.includes("/notifications/subscriptions/");

    if (!isSubscriptionsRoot && !isSubscriptionItem) {
      return jsonResponse(
        404,
        { error: `Route not found: ${method} ${path}` },
        config,
        reqOrigin
      );
    }

    if (!config.notificationsEnabled) {
      throw new ServiceUnavailableError(
        "Proactive hazard notifications are currently disabled."
      );
    }

    if (method === "POST" && isSubscriptionsRoot) {
      const parsedBody = parseValidatedJsonBody(event);
      const validPayload = validateSubscriptionCreatePayload(parsedBody);
      const token = extractManagementToken(event);
      const result = await createSubscription(ddb, config, validPayload, {
        nowMs,
        managementToken: token,
      });

      const status = result.created ? 201 : 200;
      const body = {
        ...result.subscription,
        ...(result.managementToken ? { managementToken: result.managementToken } : {}),
        simulation: true,
      };
      return jsonResponse(status, body, config, reqOrigin);
    }

    if (isSubscriptionItem) {
      const subscriptionId = extractSubscriptionId(event);
      const token = extractManagementToken(event);

      if (method === "GET") {
        const item = await getSubscriptionWithAuth(
          ddb,
          config,
          subscriptionId,
          token,
          { nowMs }
        );
        return jsonResponse(
          200,
          { ...sanitizeSubscriptionMetadata(item), simulation: true },
          config,
          reqOrigin
        );
      }

      if (method === "PATCH") {
        const parsedBody = parseValidatedJsonBody(event);
        const updates = validateSubscriptionPatchPayload(parsedBody);
        const updated = await updateSubscriptionWithAuth(
          ddb,
          config,
          subscriptionId,
          token,
          updates,
          { nowMs }
        );
        return jsonResponse(200, { ...updated, simulation: true }, config, reqOrigin);
      }

      if (method === "DELETE") {
        const deleted = await deleteSubscriptionWithAuth(
          ddb,
          config,
          subscriptionId,
          token,
          { nowMs }
        );
        return jsonResponse(200, deleted, config, reqOrigin);
      }
    }

    return jsonResponse(
      404,
      { error: `Route not found: ${method} ${path}` },
      config,
      reqOrigin
    );
  } catch (err) {
    if (err instanceof AppError) {
      return jsonResponse(err.statusCode, err.toHttpBody(), config, reqOrigin);
    }
    logger.error({
      event: "subscription_handler_error",
      errorName: err && err.name ? err.name : "Error",
    });
    return jsonResponse(500, { error: "Internal server error" }, config, reqOrigin);
  }
}

async function lambdaHandler(event, context) {
  return handleSubscriptionEvent(event, context);
}

module.exports = {
  buildCorsHeaders,
  buildConfigResponse,
  extractMethod,
  extractPath,
  extractManagementToken,
  extractSubscriptionId,
  handleSubscriptionEvent,
  lambdaHandler,
};
