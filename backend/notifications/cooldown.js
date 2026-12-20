"use strict";

const { UpdateCommand } = require("@aws-sdk/lib-dynamodb");

const { SEVERITY_RANK } = require("./config");
const { isConditionalCheckFailed } = require("./subscriptions");

const COOLDOWN_TTL_SEC = 3600;

async function acquireSegmentCooldownLock(ddb, config, event, options = {}) {
  const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
  const cutoffMs = nowMs - config.cooldownSec * 1000;
  const newRank = SEVERITY_RANK[event.newState];
  const pk = `COOLDOWN#${event.corridorId}#${event.geohash}`;
  const sk = "STATE";
  const expiresAt = Math.floor(nowMs / 1000) + COOLDOWN_TTL_SEC;

  try {
    const resp = await ddb.send(
      new UpdateCommand({
        TableName: config.deliveryRecordsTableName,
        Key: { PK: pk, SK: sk },
        UpdateExpression:
          "SET corridorId = :cid, geohash = :gh, lastEventId = :eventId, " +
          "lastSentMs = :nowMs, lastSeverityRank = :newRank, " +
          "lastStateVersion = :sver, lastResetGeneration = :gen, expiresAt = :exp",
        ConditionExpression:
          "attribute_not_exists(PK) " +
          "OR lastEventId = :eventId " +
          "OR lastResetGeneration < :gen " +
          "OR lastSeverityRank < :newRank " +
          "OR lastSentMs < :cutoffMs",
        ExpressionAttributeValues: {
          ":cid": event.corridorId,
          ":gh": event.geohash,
          ":eventId": event.eventId,
          ":nowMs": nowMs,
          ":newRank": newRank,
          ":sver": event.stateVersion,
          ":gen": event.resetGeneration,
          ":cutoffMs": cutoffMs,
          ":exp": expiresAt,
        },
        ReturnValues: "ALL_NEW",
      })
    );
    return {
      allowed: true,
      record: resp && resp.Attributes ? resp.Attributes : null,
    };
  } catch (err) {
    if (isConditionalCheckFailed(err)) {
      return { allowed: false, reason: "COOLDOWN_ACTIVE" };
    }
    throw err;
  }
}

module.exports = {
  acquireSegmentCooldownLock,
};
