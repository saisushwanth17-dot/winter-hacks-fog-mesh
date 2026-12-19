"use strict";

const crypto = require("node:crypto");
const { PutCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");

const { isConditionalCheckFailed } = require("./subscriptions");

const DELIVERY_STATUS = Object.freeze({
  PROCESSING: "PROCESSING",
  SENT: "SENT",
  RETRYABLE_FAILURE: "RETRYABLE_FAILURE",
  PERMANENT_FAILURE: "PERMANENT_FAILURE",
  SUPPRESSED: "SUPPRESSED",
  EXPIRED: "EXPIRED",
});

const RECORD_TTL_SEC = 86400;

async function acquireSubscriberLease(ddb, config, params) {
  const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const leaseOwner = params.leaseOwner || crypto.randomUUID();
  const leaseExpiresAtMs = nowMs + config.leaseDurationMs;
  const pk = `EVENT#${params.eventId}`;
  const sk = `SUB#${params.subscriptionId}`;
  const expiresAt = Math.floor(nowMs / 1000) + RECORD_TTL_SEC;

  try {
    await ddb.send(
      new PutCommand({
        TableName: config.deliveryRecordsTableName,
        Item: {
          PK: pk,
          SK: sk,
          eventId: params.eventId,
          subscriptionId: params.subscriptionId,
          corridorId: params.corridorId,
          geohash: params.geohash,
          hazardState: params.hazardState,
          stateVersion: params.stateVersion,
          transitionVersion: params.transitionVersion,
          resetGeneration: params.resetGeneration,
          deliveryStatus: DELIVERY_STATUS.PROCESSING,
          leaseOwner,
          leaseExpiresAtMs,
          attemptCount: Number(params.nextAttemptCount || 1),
          createdAtMs: Number(params.createdAtMs || nowMs),
          updatedAtMs: nowMs,
          expiresAtMs: params.eventExpiresAtMs,
          expiresAt,
        },
        ConditionExpression:
          "attribute_not_exists(PK) " +
          "OR (deliveryStatus = :retryable AND attemptCount < :maxAttempts AND (attribute_not_exists(nextRetryAtMs) OR nextRetryAtMs <= :nowMs)) " +
          "OR (deliveryStatus = :processing AND leaseExpiresAtMs < :nowMs)",
        ExpressionAttributeValues: {
          ":retryable": DELIVERY_STATUS.RETRYABLE_FAILURE,
          ":processing": DELIVERY_STATUS.PROCESSING,
          ":maxAttempts": config.maxDeliveryAttempts,
          ":nowMs": nowMs,
        },
      })
    );
    return { acquired: true, leaseOwner, leaseExpiresAtMs };
  } catch (err) {
    if (isConditionalCheckFailed(err)) {
      return { acquired: false, leaseOwner: null };
    }
    throw err;
  }
}

async function finalizeSubscriberDelivery(ddb, config, params) {
  const nowMs = typeof params.nowMs === "number" ? params.nowMs : Date.now();
  const pk = `EVENT#${params.eventId}`;
  const sk = `SUB#${params.subscriptionId}`;

  const exprValues = {
    ":processing": DELIVERY_STATUS.PROCESSING,
    ":owner": params.leaseOwner,
    ":status": params.status,
    ":attempts": Number(params.attemptCount || 1),
    ":nowMs": nowMs,
    ":statusCode": params.statusCode ?? null,
    ":errCode": params.errorCode ?? null,
    ":nextRetry": params.nextRetryAtMs ?? null,
    ":deliveredAt": params.status === DELIVERY_STATUS.SENT ? nowMs : null,
  };

  try {
    await ddb.send(
      new UpdateCommand({
        TableName: config.deliveryRecordsTableName,
        Key: { PK: pk, SK: sk },
        UpdateExpression:
          "SET deliveryStatus = :status, attemptCount = :attempts, updatedAtMs = :nowMs, " +
          "lastStatusCode = :statusCode, lastErrorCode = :errCode, " +
          "nextRetryAtMs = :nextRetry, deliveredAtMs = :deliveredAt",
        ConditionExpression:
          "attribute_exists(PK) AND deliveryStatus = :processing AND leaseOwner = :owner",
        ExpressionAttributeValues: exprValues,
      })
    );
    return true;
  } catch (err) {
    if (isConditionalCheckFailed(err)) {
      return false;
    }
    throw err;
  }
}

module.exports = {
  DELIVERY_STATUS,
  acquireSubscriberLease,
  finalizeSubscriberDelivery,
};
