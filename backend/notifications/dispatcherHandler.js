"use strict";

const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand } = require("@aws-sdk/lib-dynamodb");

const { LIFECYCLE_SK, SEVERITY_RANK, loadConfig } = require("./config");
const { acquireSegmentCooldownLock } = require("./cooldown");
const { getVapidCredentials } = require("./credentialProvider");
const {
  DELIVERY_STATUS,
  acquireSubscriberLease,
  finalizeSubscriberDelivery,
} = require("./deliveryRecords");
const { computeRemainingTtl, validateHazardEvent } = require("./eventValidation");
const logger = require("./logger");
const { buildNotificationPayload } = require("./notificationTemplates");
const {
  getAuthoritativeSubscription,
  queryCorridorSubscribersPaginated,
  removeInvalidSubscriptionConditional,
} = require("./subscriptions");
const { selectWebPushTransport } = require("./webPushTransport");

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

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headers) {
  if (!headers || typeof headers !== "object") return null;
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === "retry-after" && v !== undefined && v !== null) {
      const secs = Number(v);
      if (Number.isFinite(secs) && secs >= 0) {
        return Math.round(secs * 1000);
      }
    }
  }
  return null;
}

function computeBackoffMs(attempt, retryAfterMs = null, jitterFn = Math.random) {
  if (typeof retryAfterMs === "number" && retryAfterMs >= 0) {
    return Math.min(5000, retryAfterMs);
  }
  const base = Math.min(2000, 200 * Math.pow(2, attempt - 1));
  const jitter = Math.floor(base * 0.25 * jitterFn());
  return base + jitter;
}

function classifyPushError(err) {
  const statusCode =
    err && (err.statusCode || (err.$metadata && err.$metadata.httpStatusCode));
  if (statusCode === 404 || statusCode === 410) {
    return { kind: "PERMANENT_INVALID_SUB", statusCode, errorCode: `HTTP_${statusCode}` };
  }
  if (statusCode === 401 || statusCode === 403) {
    return { kind: "CONFIG_ERROR", statusCode, errorCode: `HTTP_${statusCode}` };
  }
  if (statusCode === 429 || (statusCode >= 500 && statusCode <= 599)) {
    return { kind: "RETRYABLE", statusCode, errorCode: `HTTP_${statusCode}` };
  }
  if (
    err &&
    (err.code === "ETIMEDOUT" ||
      err.code === "ECONNRESET" ||
      err.code === "EAI_AGAIN" ||
      err.name === "TimeoutError" ||
      /timeout/i.test(err.message || ""))
  ) {
    return { kind: "RETRYABLE", statusCode: statusCode || null, errorCode: err.code || "TIMEOUT" };
  }
  return {
    kind: "PERMANENT_OTHER",
    statusCode: statusCode || null,
    errorCode: (err && err.code) || `HTTP_${statusCode || "UNKNOWN"}`,
  };
}

async function verifyAuthoritativeSegmentState(ddb, config, event) {
  const pk = `CORRIDOR#${event.corridorId}`;
  const [lcResp, segResp] = await Promise.all([
    ddb.send(
      new GetCommand({
        TableName: config.segmentTableName,
        Key: { PK: pk, SK: LIFECYCLE_SK },
        ConsistentRead: true,
      })
    ),
    ddb.send(
      new GetCommand({
        TableName: config.segmentTableName,
        Key: { PK: pk, SK: `GH#${event.geohash}` },
        ConsistentRead: true,
      })
    ),
  ]);

  const lifecycle = lcResp && lcResp.Item;
  const activeGen = lifecycle ? Number(lifecycle.resetGeneration || 0) : 0;
  if (lifecycle && lifecycle.resetInProgress === true) {
    return { ok: false, reason: "reset_in_progress" };
  }
  if (activeGen !== event.resetGeneration) {
    return { ok: false, reason: "obsolete_reset_generation" };
  }

  const seg = segResp && segResp.Item;
  if (!seg) {
    return { ok: false, reason: "segment_missing" };
  }
  if (Number(seg.resetGeneration || 0) !== event.resetGeneration) {
    return { ok: false, reason: "segment_reset_generation_mismatch" };
  }
  const effectiveTransVer = Number(
    (seg.trustedTransitionVersion !== undefined
      ? seg.trustedTransitionVersion
      : seg.transitionVersion) || 0
  );
  if (effectiveTransVer !== event.transitionVersion) {
    return { ok: false, reason: "stale_transition_version" };
  }
  const effectiveEventId =
    seg.trustedEventId !== undefined ? seg.trustedEventId : seg.lastEventId;
  if (effectiveEventId !== event.eventId) {
    return { ok: false, reason: "event_id_superseded" };
  }
  const effectiveState =
    seg.trustedState !== undefined ? seg.trustedState : seg.state;
  if (effectiveState !== event.newState) {
    return { ok: false, reason: "current_state_mismatch" };
  }
  if (seg.trustedOrigin !== true) {
    return { ok: false, reason: "segment_not_trusted_origin" };
  }

  return { ok: true, segment: seg, resetGeneration: activeGen };
}

async function runConcurrencyLimited(items, concurrency, workerFn) {
  const results = [];
  let index = 0;

  async function worker() {
    while (index < items.length) {
      const currentIdx = index;
      index += 1;
      results[currentIdx] = await workerFn(items[currentIdx]);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, items.length)) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

async function deliverToSubscriber({
  ddb,
  config,
  event,
  subscriberSnapshot,
  vapidCredentials,
  transport,
  nowFn,
  sleepFn,
  context,
  metrics,
  ensureFreshState,
}) {
  const subId = subscriberSnapshot.subscriptionId;

  const entryFresh = await ensureFreshState(false);
  if (!entryFresh.ok) {
    metrics.abortedStaleState += 1;
    return {
      subscriptionId: subId,
      outcome: "ABORTED_STALE_STATE",
      reason: entryFresh.reason,
    };
  }

  // Step 8: Strongly consistent revalidation to guard against stale GSI results
  const authSub = await getAuthoritativeSubscription(ddb, config, subId);
  const checkNowMs = nowFn();
  if (
    !authSub ||
    !authSub.enabled ||
    Number(authSub.expiresAtMs || 0) <= checkNowMs ||
    authSub.corridorId !== event.corridorId
  ) {
    metrics.skippedStaleSub += 1;
    return { subscriptionId: subId, outcome: "SKIPPED_INACTIVE_OR_STALE" };
  }

  const eventRank = SEVERITY_RANK[event.newState] ?? 0;
  const subMinRank = SEVERITY_RANK[authSub.minSeverity] ?? 1;
  if (eventRank < subMinRank) {
    metrics.skippedSeverity += 1;
    return { subscriptionId: subId, outcome: "SKIPPED_BELOW_MIN_SEVERITY" };
  }

  const ttlCheckBeforeLease = computeRemainingTtl(
    event.expiresAtMs,
    checkNowMs,
    config.eventLifetimeSec
  );
  if (ttlCheckBeforeLease.expired) {
    metrics.expiredBeforeSend += 1;
    return { subscriptionId: subId, outcome: "EXPIRED" };
  }

  // Step 10: Atomic processing lease acquisition
  const lease = await acquireSubscriberLease(ddb, config, {
    eventId: event.eventId,
    subscriptionId: subId,
    corridorId: event.corridorId,
    geohash: event.geohash,
    hazardState: event.newState,
    stateVersion: event.stateVersion,
    transitionVersion: event.transitionVersion,
    resetGeneration: event.resetGeneration,
    eventExpiresAtMs: event.expiresAtMs,
    nowMs: checkNowMs,
  });

  if (!lease.acquired) {
    metrics.duplicateSuppressed += 1;
    return { subscriptionId: subId, outcome: "DUPLICATE_OR_LEASED" };
  }

  const { serialized } = buildNotificationPayload(event, authSub.language);

  let attempt = 0;
  let finalStatus = DELIVERY_STATUS.RETRYABLE_FAILURE;
  let lastStatusCode = null;
  let lastErrorCode = null;
  let nextRetryAtMs = null;

  while (attempt < config.maxDeliveryAttempts) {
    attempt += 1;
    const attemptNowMs = nowFn();

    if (
      context &&
      typeof context.getRemainingTimeInMillis === "function" &&
      context.getRemainingTimeInMillis() < 1500
    ) {
      lastErrorCode = "LAMBDA_TIMEOUT_GUARD";
      nextRetryAtMs = attemptNowMs + 500;
      break;
    }

    if (attemptNowMs >= lease.leaseExpiresAtMs - 1500) {
      lastErrorCode = "LEASE_EXPIRING_GUARD";
      nextRetryAtMs = attemptNowMs + 500;
      break;
    }

    const ttlState = computeRemainingTtl(
      event.expiresAtMs,
      attemptNowMs,
      config.eventLifetimeSec
    );
    if (ttlState.expired) {
      finalStatus = DELIVERY_STATUS.EXPIRED;
      lastErrorCode = "EVENT_EXPIRED";
      metrics.expiredBeforeSend += 1;
      break;
    }

    const preSendFresh = await ensureFreshState(attempt > 1);
    if (!preSendFresh.ok) {
      finalStatus = DELIVERY_STATUS.SUPPRESSED;
      lastErrorCode = `STALE_${String(preSendFresh.reason || "STATE").toUpperCase()}`;
      nextRetryAtMs = null;
      metrics.abortedStaleState += 1;
      break;
    }

    metrics.attempted += 1;
    try {
      const sendResp = await transport.sendNotification(
        {
          endpoint: authSub.endpoint,
          keys: { p256dh: authSub.p256dh, auth: authSub.auth },
        },
        serialized,
        {
          subscriptionId: subId,
          language: authSub.language,
          TTL: ttlState.ttlSeconds,
          urgency: event.newState === "PILEUP_RISK" ? "high" : "normal",
          vapidDetails: vapidCredentials,
        }
      );
      lastStatusCode = sendResp.statusCode || 201;
      finalStatus = DELIVERY_STATUS.SENT;
      lastErrorCode = null;
      nextRetryAtMs = null;
      metrics.sent += 1;
      break;
    } catch (err) {
      const classified = classifyPushError(err);
      lastStatusCode = classified.statusCode;
      lastErrorCode = classified.errorCode;

      if (classified.kind === "PERMANENT_INVALID_SUB") {
        finalStatus = DELIVERY_STATUS.PERMANENT_FAILURE;
        metrics.permanentFailures += 1;
        const pruned = await removeInvalidSubscriptionConditional(
          ddb,
          config,
          subId,
          authSub.revision
        );
        if (pruned) {
          metrics.invalidSubscriptionsRemoved += 1;
        }
        break;
      }

      if (classified.kind === "CONFIG_ERROR") {
        // Server credential error: NEVER delete valid subscriber records
        finalStatus = DELIVERY_STATUS.PERMANENT_FAILURE;
        metrics.permanentFailures += 1;
        break;
      }

      if (classified.kind === "PERMANENT_OTHER") {
        finalStatus = DELIVERY_STATUS.PERMANENT_FAILURE;
        metrics.permanentFailures += 1;
        break;
      }

      // RETRYABLE
      const retryAfterMs = parseRetryAfterMs(err && err.headers);
      const delayMs = computeBackoffMs(attempt, retryAfterMs);
      const projectedMs = nowFn() + delayMs;
      if (projectedMs >= event.expiresAtMs) {
        finalStatus = DELIVERY_STATUS.EXPIRED;
        lastErrorCode = "RETRY_PAST_EXPIRATION";
        metrics.expiredBeforeSend += 1;
        break;
      }
      if (attempt >= config.maxDeliveryAttempts) {
        finalStatus = DELIVERY_STATUS.RETRYABLE_FAILURE;
        nextRetryAtMs = projectedMs;
        metrics.retryableFailures += 1;
        break;
      }
      if (
        context &&
        typeof context.getRemainingTimeInMillis === "function" &&
        context.getRemainingTimeInMillis() < delayMs + 1500
      ) {
        finalStatus = DELIVERY_STATUS.RETRYABLE_FAILURE;
        nextRetryAtMs = projectedMs;
        metrics.retryableFailures += 1;
        break;
      }
      await sleepFn(delayMs);
    }
  }

  await finalizeSubscriberDelivery(ddb, config, {
    eventId: event.eventId,
    subscriptionId: subId,
    leaseOwner: lease.leaseOwner,
    status: finalStatus,
    attemptCount: attempt,
    statusCode: lastStatusCode,
    errorCode: lastErrorCode,
    nextRetryAtMs,
    nowMs: nowFn(),
  });

  return { subscriptionId: subId, outcome: finalStatus };
}

async function dispatchHazardNotifications(inputEvent, context = null, deps = {}) {
  const startMs = Date.now();
  const nowFn = deps.nowFn || (() => Date.now());
  const sleepFn = deps.sleepFn || defaultSleep;
  const config = deps.config || loadConfig();
  const ddb = deps.ddbClient || getDefaultDdbClient();

  const metrics = {
    eventsReceived: 1,
    eligibleSubscriptions: 0,
    attempted: 0,
    sent: 0,
    duplicateSuppressed: 0,
    cooldownSuppressed: 0,
    retryableFailures: 0,
    permanentFailures: 0,
    invalidSubscriptionsRemoved: 0,
    expiredBeforeSend: 0,
    skippedStaleSub: 0,
    skippedSeverity: 0,
    abortedStaleState: 0,
  };

  // Step 1: Feature flag gate
  if (!config.notificationsEnabled) {
    logger.info({
      event: "dispatcher_skipped_disabled",
      eventId: inputEvent && inputEvent.eventId ? inputEvent.eventId : null,
    });
    return { status: "DISABLED", metrics, results: [] };
  }

  // Step 2-4: Event contract & expiration validation
  const nowMs = nowFn();
  const validation = validateHazardEvent(inputEvent, {
    nowMs,
    eventLifetimeSec: config.eventLifetimeSec,
  });
  if (!validation.valid) {
    const status =
      validation.reason === "event_expired"
        ? "EXPIRED"
        : validation.reason === "notification_not_eligible" ||
          validation.reason === "ineligible_transition" ||
          validation.reason === "untrusted_telemetry_origin"
        ? "INELIGIBLE"
        : "INVALID_EVENT";
    logger.warn({
      event: "dispatcher_rejected_event",
      reason: validation.reason,
      eventId: inputEvent && inputEvent.eventId ? inputEvent.eventId : null,
    });
    return { status, reason: validation.reason, metrics, results: [] };
  }

  // Step 5-6: Authoritative state & resetGeneration verification
  const authCheck = await verifyAuthoritativeSegmentState(ddb, config, inputEvent);
  if (!authCheck.ok) {
    logger.info({
      event: "dispatcher_skipped_stale_state",
      reason: authCheck.reason,
      eventId: inputEvent.eventId,
    });
    return { status: "STALE_STATE", reason: authCheck.reason, metrics, results: [] };
  }

  // Load VAPID credentials cleanly before outbound work
  let vapidCredentials;
  try {
    vapidCredentials = await getVapidCredentials(config, {
      ssmClient: deps.ssmClient,
      nowMs: nowFn(),
    });
  } catch (credErr) {
    logger.error({
      event: "dispatcher_credential_error",
      eventId: inputEvent.eventId,
      errorName: credErr && credErr.name ? credErr.name : "ConfigError",
    });
    return {
      status: "CONFIGURATION_FAILURE",
      reason: "Invalid or unavailable VAPID credentials",
      metrics,
      results: [],
    };
  }

  // Step 7: Paginated GSI query for matching corridor subscribers
  const queryResp = await queryCorridorSubscribersPaginated(
    ddb,
    config,
    inputEvent.corridorId,
    {
      nowMs: nowFn(),
      exclusiveStartKey: deps.exclusiveStartKey,
      limit: config.maxSubscribersPerBatch,
    }
  );
  const subscribers = queryResp.items;
  metrics.eligibleSubscriptions = subscribers.length;

  if (subscribers.length === 0) {
    logger.info({
      event: "dispatcher_no_subscribers",
      eventId: inputEvent.eventId,
      corridorId: inputEvent.corridorId,
    });
    return {
      status: "NO_SUBSCRIBERS",
      metrics,
      hasMoreSubscribers: false,
      lastEvaluatedKey: null,
      results: [],
    };
  }

  // Step 11: Acquire severity-aware segment cooldown lock (allows same eventId retries!)
  const cooldown = await acquireSegmentCooldownLock(ddb, config, inputEvent, {
    nowMs: nowFn(),
  });
  if (!cooldown.allowed) {
    metrics.cooldownSuppressed = subscribers.length;
    logger.info({
      event: "dispatcher_suppressed_by_cooldown",
      eventId: inputEvent.eventId,
      corridorId: inputEvent.corridorId,
      geohash: inputEvent.geohash,
    });
    return { status: "SUPPRESSED_BY_COOLDOWN", metrics, results: [] };
  }

  const transport = selectWebPushTransport(config, {
    transport: deps.transport,
    mockBehavior: deps.mockBehavior,
    dnsLookup: deps.dnsLookup,
  });

  // Short-window authoritative state guard (avoids N*2 extra reads on fast batches while catching mid-dispatch resets/retries)
  const freshnessIntervalMs =
    typeof deps.freshnessCheckIntervalMs === "number"
      ? deps.freshnessCheckIntervalMs
      : 250;
  let lastVerifiedMs = nowFn();
  let lastFreshnessResult = authCheck;
  let inFlightFreshnessCheck = null;

  async function ensureFreshState(force = false) {
    if (!lastFreshnessResult.ok) {
      return lastFreshnessResult;
    }
    const curMs = nowFn();
    if (!force && curMs - lastVerifiedMs < freshnessIntervalMs) {
      return lastFreshnessResult;
    }
    if (!inFlightFreshnessCheck) {
      inFlightFreshnessCheck = verifyAuthoritativeSegmentState(
        ddb,
        config,
        inputEvent
      )
        .then((res) => {
          lastFreshnessResult = res;
          lastVerifiedMs = nowFn();
          return res;
        })
        .finally(() => {
          inFlightFreshnessCheck = null;
        });
    }
    return inFlightFreshnessCheck;
  }

  // Deliver with bounded concurrency
  const results = await runConcurrencyLimited(
    subscribers,
    config.deliveryConcurrency,
    (sub) =>
      deliverToSubscriber({
        ddb,
        config,
        event: inputEvent,
        subscriberSnapshot: sub,
        vapidCredentials,
        transport,
        nowFn,
        sleepFn,
        context,
        metrics,
        ensureFreshState,
      })
  );

  const durationMs = Math.max(0, Date.now() - startMs);
  logger.info({
    event: "dispatcher_completed",
    eventId: inputEvent.eventId,
    corridorId: inputEvent.corridorId,
    geohash: inputEvent.geohash,
    newState: inputEvent.newState,
    hasMoreSubscribers: queryResp.hasMore,
    durationMs,
    ...metrics,
  });

  return {
    status: queryResp.hasMore ? "PARTIAL_BATCH_CONTINUATION_AVAILABLE" : "COMPLETED",
    hasMoreSubscribers: queryResp.hasMore,
    lastEvaluatedKey: queryResp.lastEvaluatedKey,
    durationMs,
    metrics,
    results,
  };
}

async function lambdaHandler(event, context) {
  return dispatchHazardNotifications(event, context);
}

module.exports = {
  parseRetryAfterMs,
  computeBackoffMs,
  classifyPushError,
  verifyAuthoritativeSegmentState,
  dispatchHazardNotifications,
  lambdaHandler,
};
