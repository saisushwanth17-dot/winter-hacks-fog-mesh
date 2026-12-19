"use strict";

const crypto = require("node:crypto");
const {
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  QueryCommand,
} = require("@aws-sdk/lib-dynamodb");

const {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} = require("./errors");
const logger = require("./logger");

const DAY_MS = 24 * 60 * 60 * 1000;

function isConditionalCheckFailed(err) {
  return Boolean(
    err &&
      (err.name === "ConditionalCheckFailedException" ||
        err.Code === "ConditionalCheckFailedException" ||
        (err.$metadata && err.code === "ConditionalCheckFailedException"))
  );
}

function computeSubscriptionId(endpoint) {
  return crypto.createHash("sha256").update(endpoint, "utf8").digest("hex").slice(0, 32);
}

function generateManagementToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function hashManagementToken(token) {
  return crypto.createHash("sha256").update(String(token), "utf8").digest("hex");
}

function verifyManagementToken(providedToken, expectedHashHex) {
  if (typeof providedToken !== "string" || !providedToken.trim() || !expectedHashHex) {
    return false;
  }
  const actualBuf = Buffer.from(hashManagementToken(providedToken.trim()), "hex");
  const expectedBuf = Buffer.from(String(expectedHashHex), "hex");
  if (actualBuf.length !== expectedBuf.length || actualBuf.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function sanitizeSubscriptionMetadata(item) {
  return {
    subscriptionId: item.subscriptionId,
    corridorId: item.corridorId,
    minSeverity: item.minSeverity,
    language: item.language,
    enabled: Boolean(item.enabled),
    revision: Number(item.revision || 1),
    createdAtMs: Number(item.createdAtMs),
    updatedAtMs: Number(item.updatedAtMs),
    expiresAtMs: Number(item.expiresAtMs),
  };
}

async function createSubscription(ddb, config, input, options = {}) {
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const ttlMs = config.subscriptionTtlDays * DAY_MS;
  const expiresAtMs = nowMs + ttlMs;
  const expiresAt = Math.floor(expiresAtMs / 1000);

  const subscriptionId = computeSubscriptionId(input.subscription.endpoint);
  const pk = `SUB#${subscriptionId}`;
  const sk = "META";
  const managementToken = generateManagementToken();
  const managementCredentialHash = hashManagementToken(managementToken);

  const item = {
    PK: pk,
    SK: sk,
    GSI1PK: `CORRIDOR#${input.corridorId}`,
    GSI1SK: pk,
    subscriptionId,
    corridorId: input.corridorId,
    endpoint: input.subscription.endpoint,
    p256dh: input.subscription.keys.p256dh,
    auth: input.subscription.keys.auth,
    language: input.language,
    minSeverity: input.minSeverity,
    enabled: true,
    managementCredentialHash,
    revision: 1,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
    expiresAtMs,
    expiresAt,
  };

  try {
    await ddb.send(
      new PutCommand({
        TableName: config.pushSubscriptionsTableName,
        Item: item,
        ConditionExpression: "attribute_not_exists(PK)",
      })
    );

    logger.info({
      event: "subscription_created",
      subscriptionId,
      corridorId: input.corridorId,
      language: input.language,
      minSeverity: input.minSeverity,
    });

    return {
      created: true,
      managementToken,
      subscription: sanitizeSubscriptionMetadata(item),
    };
  } catch (err) {
    if (!isConditionalCheckFailed(err)) {
      throw err;
    }
  }

  // Existing item exists: inspect expiration & optional ownership token
  const existingResp = await ddb.send(
    new GetCommand({
      TableName: config.pushSubscriptionsTableName,
      Key: { PK: pk, SK: sk },
      ConsistentRead: true,
    })
  );
  const existing = existingResp && existingResp.Item;
  if (!existing) {
    throw new ConflictError("Concurrent subscription modification; retry request.");
  }

  const isExpired = Number(existing.expiresAtMs || 0) <= nowMs;
  if (isExpired) {
    try {
      await ddb.send(
        new PutCommand({
          TableName: config.pushSubscriptionsTableName,
          Item: item,
          ConditionExpression: "attribute_exists(PK) AND expiresAtMs <= :nowMs",
          ExpressionAttributeValues: { ":nowMs": nowMs },
        })
      );
      logger.info({
        event: "expired_subscription_replaced",
        subscriptionId,
        corridorId: input.corridorId,
      });
      return {
        created: true,
        managementToken,
        subscription: sanitizeSubscriptionMetadata(item),
      };
    } catch (replaceErr) {
      if (isConditionalCheckFailed(replaceErr)) {
        throw new ConflictError("Concurrent subscription replacement; retry request.");
      }
      throw replaceErr;
    }
  }

  // Active subscription: require matching management token to prevent takeover
  const providedToken = options.managementToken;
  if (!providedToken || !verifyManagementToken(providedToken, existing.managementCredentialHash)) {
    throw new ConflictError(
      "An active subscription already exists for this push endpoint; valid ownership token required."
    );
  }

  const nextRevision = Number(existing.revision || 1) + 1;
  const updatedResp = await ddb.send(
    new UpdateCommand({
      TableName: config.pushSubscriptionsTableName,
      Key: { PK: pk, SK: sk },
      UpdateExpression:
        "SET corridorId = :cid, GSI1PK = :gpk, p256dh = :p256, auth = :auth, " +
        "#lang = :lang, minSeverity = :sev, enabled = :enabled, revision = :nextRev, " +
        "updatedAtMs = :nowMs, expiresAtMs = :expMs, expiresAt = :exp",
      ConditionExpression: "attribute_exists(PK) AND revision = :curRev",
      ExpressionAttributeNames: { "#lang": "language" },
      ExpressionAttributeValues: {
        ":cid": input.corridorId,
        ":gpk": `CORRIDOR#${input.corridorId}`,
        ":p256": input.subscription.keys.p256dh,
        ":auth": input.subscription.keys.auth,
        ":lang": input.language,
        ":sev": input.minSeverity,
        ":enabled": true,
        ":nextRev": nextRevision,
        ":curRev": Number(existing.revision || 1),
        ":nowMs": nowMs,
        ":expMs": expiresAtMs,
        ":exp": expiresAt,
      },
      ReturnValues: "ALL_NEW",
    })
  );

  return {
    created: false,
    managementToken: null,
    subscription: sanitizeSubscriptionMetadata(updatedResp.Attributes),
  };
}

async function getSubscriptionWithAuth(ddb, config, subscriptionId, managementToken, options = {}) {
  if (!managementToken) {
    throw new UnauthorizedError("Missing X-Subscription-Token header.");
  }
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const resp = await ddb.send(
    new GetCommand({
      TableName: config.pushSubscriptionsTableName,
      Key: { PK: `SUB#${subscriptionId}`, SK: "META" },
      ConsistentRead: true,
    })
  );
  const item = resp && resp.Item;
  if (!item) {
    throw new NotFoundError("Subscription not found.");
  }
  if (!verifyManagementToken(managementToken, item.managementCredentialHash)) {
    throw new ForbiddenError("Invalid subscription ownership token.");
  }
  if (Number(item.expiresAtMs || 0) <= nowMs) {
    throw new NotFoundError("Subscription has expired.");
  }
  return item;
}

async function updateSubscriptionWithAuth(ddb, config, subscriptionId, managementToken, updates, options = {}) {
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const existing = await getSubscriptionWithAuth(
    ddb,
    config,
    subscriptionId,
    managementToken,
    { nowMs }
  );

  if (
    updates.subscription &&
    computeSubscriptionId(updates.subscription.endpoint) !== subscriptionId
  ) {
    throw new ConflictError("Rotated endpoint does not match subscriptionId.");
  }

  const nextRevision = Number(existing.revision || 1) + 1;
  const corridorId = updates.corridorId ?? existing.corridorId;
  const language = updates.language ?? existing.language;
  const minSeverity = updates.minSeverity ?? existing.minSeverity;
  const enabled = updates.enabled !== undefined ? updates.enabled : Boolean(existing.enabled);
  const p256dh = updates.subscription ? updates.subscription.keys.p256dh : existing.p256dh;
  const auth = updates.subscription ? updates.subscription.keys.auth : existing.auth;

  const shouldRenew = updates.renew !== false;
  const expiresAtMs = shouldRenew
    ? nowMs + config.subscriptionTtlDays * DAY_MS
    : Number(existing.expiresAtMs);
  const expiresAt = Math.floor(expiresAtMs / 1000);

  try {
    const updatedResp = await ddb.send(
      new UpdateCommand({
        TableName: config.pushSubscriptionsTableName,
        Key: { PK: `SUB#${subscriptionId}`, SK: "META" },
        UpdateExpression:
          "SET corridorId = :cid, GSI1PK = :gpk, #lang = :lang, minSeverity = :sev, " +
          "enabled = :enabled, p256dh = :p256, auth = :auth, revision = :nextRev, " +
          "updatedAtMs = :nowMs, expiresAtMs = :expMs, expiresAt = :exp",
        ConditionExpression: "attribute_exists(PK) AND revision = :curRev",
        ExpressionAttributeNames: { "#lang": "language" },
        ExpressionAttributeValues: {
          ":cid": corridorId,
          ":gpk": `CORRIDOR#${corridorId}`,
          ":lang": language,
          ":sev": minSeverity,
          ":enabled": enabled,
          ":p256": p256dh,
          ":auth": auth,
          ":nextRev": nextRevision,
          ":curRev": Number(existing.revision || 1),
          ":nowMs": nowMs,
          ":expMs": expiresAtMs,
          ":exp": expiresAt,
        },
        ReturnValues: "ALL_NEW",
      })
    );
    return sanitizeSubscriptionMetadata(updatedResp.Attributes);
  } catch (err) {
    if (isConditionalCheckFailed(err)) {
      throw new ConflictError("Concurrent subscription update; retry request.");
    }
    throw err;
  }
}

async function deleteSubscriptionWithAuth(ddb, config, subscriptionId, managementToken, options = {}) {
  if (!managementToken) {
    throw new UnauthorizedError("Missing X-Subscription-Token header.");
  }
  const resp = await ddb.send(
    new GetCommand({
      TableName: config.pushSubscriptionsTableName,
      Key: { PK: `SUB#${subscriptionId}`, SK: "META" },
      ConsistentRead: true,
    })
  );
  const item = resp && resp.Item;
  if (!item) {
    throw new NotFoundError("Subscription not found.");
  }
  if (!verifyManagementToken(managementToken, item.managementCredentialHash)) {
    throw new ForbiddenError("Invalid subscription ownership token.");
  }

  try {
    await ddb.send(
      new DeleteCommand({
        TableName: config.pushSubscriptionsTableName,
        Key: { PK: `SUB#${subscriptionId}`, SK: "META" },
        ConditionExpression: "attribute_exists(PK) AND revision = :curRev",
        ExpressionAttributeValues: { ":curRev": Number(item.revision || 1) },
      })
    );
  } catch (err) {
    if (isConditionalCheckFailed(err)) {
      throw new ConflictError("Concurrent subscription deletion conflict; retry.");
    }
    throw err;
  }

  logger.info({
    event: "subscription_deleted",
    subscriptionId,
    corridorId: item.corridorId,
  });

  return { deleted: true, subscriptionId };
}

async function queryCorridorSubscribersPaginated(
  ddb,
  config,
  corridorId,
  options = {}
) {
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const limit = options.limit || config.maxSubscribersPerBatch;
  const collected = [];
  let exclusiveStartKey = options.exclusiveStartKey || undefined;
  let hasMore = false;

  do {
    const resp = await ddb.send(
      new QueryCommand({
        TableName: config.pushSubscriptionsTableName,
        IndexName: "CorridorSubscribersIndex",
        KeyConditionExpression: "GSI1PK = :gpk",
        FilterExpression: "enabled = :true AND expiresAtMs > :nowMs",
        ExpressionAttributeValues: {
          ":gpk": `CORRIDOR#${corridorId}`,
          ":true": true,
          ":nowMs": nowMs,
        },
        ExclusiveStartKey: exclusiveStartKey,
        Limit: Math.max(1, limit - collected.length),
      })
    );
    const items = Array.isArray(resp && resp.Items) ? resp.Items : [];
    for (const item of items) {
      collected.push(item);
      if (collected.length >= limit) {
        break;
      }
    }
    exclusiveStartKey = resp && resp.LastEvaluatedKey;
    hasMore = Boolean(exclusiveStartKey);
    if (collected.length >= limit) {
      break;
    }
  } while (exclusiveStartKey);

  return {
    items: collected,
    lastEvaluatedKey: exclusiveStartKey || null,
    hasMore,
  };
}

async function getAuthoritativeSubscription(ddb, config, subscriptionId) {
  const resp = await ddb.send(
    new GetCommand({
      TableName: config.pushSubscriptionsTableName,
      Key: { PK: `SUB#${subscriptionId}`, SK: "META" },
      ConsistentRead: true,
    })
  );
  return (resp && resp.Item) || null;
}

async function removeInvalidSubscriptionConditional(
  ddb,
  config,
  subscriptionId,
  expectedRevision
) {
  try {
    await ddb.send(
      new DeleteCommand({
        TableName: config.pushSubscriptionsTableName,
        Key: { PK: `SUB#${subscriptionId}`, SK: "META" },
        ConditionExpression: "attribute_exists(PK) AND revision = :rev",
        ExpressionAttributeValues: { ":rev": Number(expectedRevision) },
      })
    );
    logger.info({
      event: "invalid_subscription_pruned",
      subscriptionId,
      expectedRevision: Number(expectedRevision),
    });
    return true;
  } catch (err) {
    if (isConditionalCheckFailed(err)) {
      logger.warn({
        event: "invalid_subscription_prune_skipped_revision_changed",
        subscriptionId,
        expectedRevision: Number(expectedRevision),
      });
      return false;
    }
    throw err;
  }
}

module.exports = {
  isConditionalCheckFailed,
  computeSubscriptionId,
  generateManagementToken,
  hashManagementToken,
  verifyManagementToken,
  sanitizeSubscriptionMetadata,
  createSubscription,
  getSubscriptionWithAuth,
  updateSubscriptionWithAuth,
  deleteSubscriptionWithAuth,
  queryCorridorSubscribersPaginated,
  getAuthoritativeSubscription,
  removeInvalidSubscriptionConditional,
};
