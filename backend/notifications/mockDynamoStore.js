"use strict";

function makeCondFailedError() {
  const err = new Error("The conditional request failed");
  err.name = "ConditionalCheckFailedException";
  err.Code = "ConditionalCheckFailedException";
  return err;
}

class InMemoryDynamoStore {
  constructor() {
    this.tables = {
      PushSubscriptions: new Map(),
      NotificationDeliveryRecords: new Map(),
      CorridorSegmentState: new Map(),
    };
  }

  getTableMap(tableName) {
    if (!this.tables[tableName]) {
      this.tables[tableName] = new Map();
    }
    return this.tables[tableName];
  }

  makeKey(keyObj) {
    return `${keyObj.PK}:::${keyObj.SK}`;
  }

  clone(val) {
    return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
  }

  evaluateCondition(existing, condExpr, vals = {}) {
    if (!condExpr) return true;

    if (condExpr === "attribute_not_exists(PK)") {
      return existing === undefined;
    }
    if (condExpr === "attribute_exists(PK) AND expiresAtMs <= :nowMs") {
      return existing !== undefined && Number(existing.expiresAtMs || 0) <= Number(vals[":nowMs"]);
    }
    if (condExpr === "attribute_exists(PK) AND revision = :curRev") {
      return existing !== undefined && Number(existing.revision || 1) === Number(vals[":curRev"]);
    }
    if (condExpr === "attribute_exists(PK) AND revision = :rev") {
      return existing !== undefined && Number(existing.revision || 1) === Number(vals[":rev"]);
    }
    if (
      condExpr ===
      "attribute_exists(PK) AND deliveryStatus = :processing AND leaseOwner = :owner"
    ) {
      return (
        existing !== undefined &&
        existing.deliveryStatus === vals[":processing"] &&
        existing.leaseOwner === vals[":owner"]
      );
    }
    if (condExpr.includes("deliveryStatus = :retryable") && condExpr.includes("leaseExpiresAtMs < :nowMs")) {
      if (existing === undefined) return true;
      const nowMs = Number(vals[":nowMs"]);
      const retryReady =
        existing.deliveryStatus === vals[":retryable"] &&
        Number(existing.attemptCount || 0) < Number(vals[":maxAttempts"]) &&
        (existing.nextRetryAtMs === undefined ||
          existing.nextRetryAtMs === null ||
          Number(existing.nextRetryAtMs) <= nowMs);
      const leaseExpired =
        existing.deliveryStatus === vals[":processing"] &&
        Number(existing.leaseExpiresAtMs || 0) < nowMs;
      return retryReady || leaseExpired;
    }
    if (condExpr.includes("lastEventId = :eventId") && condExpr.includes("lastSentMs < :cutoffMs")) {
      if (existing === undefined) return true;
      if (existing.lastEventId === vals[":eventId"]) return true;
      if (Number(existing.lastResetGeneration ?? -1) < Number(vals[":gen"])) return true;
      if (Number(existing.lastSeverityRank ?? 0) < Number(vals[":newRank"])) return true;
      if (Number(existing.lastSentMs ?? 0) < Number(vals[":cutoffMs"])) return true;
      return false;
    }

    throw new Error(`Unsupported mock ConditionExpression: ${condExpr}`);
  }

  async send(command) {
    const cmdName = command && command.constructor ? command.constructor.name : "";
    const input = command.input || {};
    const table = this.getTableMap(input.TableName);

    if (cmdName === "GetCommand") {
      const item = table.get(this.makeKey(input.Key));
      return item ? { Item: this.clone(item) } : {};
    }

    if (cmdName === "PutCommand") {
      const k = this.makeKey({ PK: input.Item.PK, SK: input.Item.SK });
      const existing = table.get(k);
      if (!this.evaluateCondition(existing, input.ConditionExpression, input.ExpressionAttributeValues)) {
        throw makeCondFailedError();
      }
      table.set(k, this.clone(input.Item));
      return {};
    }

    if (cmdName === "DeleteCommand") {
      const k = this.makeKey(input.Key);
      const existing = table.get(k);
      if (!this.evaluateCondition(existing, input.ConditionExpression, input.ExpressionAttributeValues)) {
        throw makeCondFailedError();
      }
      table.delete(k);
      return {};
    }

    if (cmdName === "UpdateCommand") {
      const k = this.makeKey(input.Key);
      const existing = table.get(k);
      if (!this.evaluateCondition(existing, input.ConditionExpression, input.ExpressionAttributeValues)) {
        throw makeCondFailedError();
      }
      const next = existing ? this.clone(existing) : { PK: input.Key.PK, SK: input.Key.SK };
      const vals = input.ExpressionAttributeValues || {};
      const expr = input.UpdateExpression || "";

      if (expr.includes("deliveryStatus = :status")) {
        next.deliveryStatus = vals[":status"];
        next.attemptCount = vals[":attempts"];
        next.updatedAtMs = vals[":nowMs"];
        next.lastStatusCode = vals[":statusCode"];
        next.lastErrorCode = vals[":errCode"];
        next.nextRetryAtMs = vals[":nextRetry"];
        next.deliveredAtMs = vals[":deliveredAt"];
      } else if (expr.includes("lastEventId = :eventId")) {
        next.corridorId = vals[":cid"];
        next.geohash = vals[":gh"];
        next.lastEventId = vals[":eventId"];
        next.lastSentMs = vals[":nowMs"];
        next.lastSeverityRank = vals[":newRank"];
        next.lastStateVersion = vals[":sver"];
        next.lastResetGeneration = vals[":gen"];
        next.expiresAt = vals[":exp"];
      } else if (expr.includes("revision = :nextRev")) {
        next.corridorId = vals[":cid"];
        next.GSI1PK = vals[":gpk"];
        next.language = vals[":lang"];
        next.minSeverity = vals[":sev"];
        next.enabled = vals[":enabled"];
        next.p256dh = vals[":p256"];
        next.auth = vals[":auth"];
        next.revision = vals[":nextRev"];
        next.updatedAtMs = vals[":nowMs"];
        next.expiresAtMs = vals[":expMs"];
        next.expiresAt = vals[":exp"];
      }

      table.set(k, next);
      return { Attributes: this.clone(next) };
    }

    if (cmdName === "QueryCommand") {
      const vals = input.ExpressionAttributeValues || {};
      const allItems = Array.from(table.values());
      let filtered = allItems;
      if (input.IndexName === "CorridorSubscribersIndex") {
        filtered = allItems.filter((it) => it.GSI1PK === vals[":gpk"]);
      } else if (vals[":pk"]) {
        filtered = allItems.filter((it) => it.PK === vals[":pk"]);
      }

      if (input.FilterExpression && input.FilterExpression.includes("enabled = :true")) {
        filtered = filtered.filter(
          (it) => it.enabled === true && Number(it.expiresAtMs || 0) > Number(vals[":nowMs"])
        );
      }

      filtered.sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
      const startIndex = input.ExclusiveStartKey ? Number(input.ExclusiveStartKey.idx || 0) : 0;
      const limit = Number(input.Limit || filtered.length || 100);
      const page = filtered.slice(startIndex, startIndex + limit).map((it) => this.clone(it));
      const nextIdx = startIndex + page.length;
      const out = { Items: page };
      if (nextIdx < filtered.length) {
        out.LastEvaluatedKey = { idx: nextIdx };
      }
      return out;
    }

    throw new Error(`Unsupported mock DynamoDB command: ${cmdName}`);
  }
}

module.exports = {
  InMemoryDynamoStore,
  makeCondFailedError,
};
