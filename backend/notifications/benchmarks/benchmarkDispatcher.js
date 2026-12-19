"use strict";

const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");

const { LIFECYCLE_SK, loadConfig } = require("../config");
const { acquireSegmentCooldownLock } = require("../cooldown");
const { acquireSubscriberLease } = require("../deliveryRecords");
const { dispatchHazardNotifications } = require("../dispatcherHandler");
const { buildExpectedEventId, validateHazardEvent } = require("../eventValidation");
const { InMemoryDynamoStore } = require("../mockDynamoStore");
const { buildNotificationPayload } = require("../notificationTemplates");
const { queryCorridorSubscribersPaginated } = require("../subscriptions");

function makeSyntheticKeys() {
  return {
    p256dh: "B" + "A".repeat(86),
    auth: "AAAAAAAAAAAAAAAAAAAAAA",
  };
}

function percentile(sorted, pct) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1)
  );
  return Number(sorted[idx].toFixed(3));
}

function createCountingStore() {
  const inner = new InMemoryDynamoStore();
  const counts = { GetCommand: 0, PutCommand: 0, UpdateCommand: 0, DeleteCommand: 0, QueryCommand: 0 };
  const origSend = inner.send.bind(inner);
  inner.send = async (cmd) => {
    const name = cmd && cmd.constructor ? cmd.constructor.name : "Other";
    if (counts[name] !== undefined) counts[name] += 1;
    return origSend(cmd);
  };
  return { store: inner, counts };
}

function seedSubscribers(store, config, corridorId, count, nowMs) {
  const keys = makeSyntheticKeys();
  const subTable = store.getTableMap(config.pushSubscriptionsTableName);
  const expiresAtMs = nowMs + 7 * 24 * 60 * 60 * 1000;
  const expiresAt = Math.floor(expiresAtMs / 1000);
  for (let i = 0; i < count; i += 1) {
    const endpoint = `https://fcm.googleapis.com/fcm/send/bench-${i}-${crypto.randomBytes(4).toString("hex")}`;
    const subId = crypto.createHash("sha256").update(endpoint).digest("hex").slice(0, 32);
    subTable.set(`SUB#${subId}:::META`, {
      PK: `SUB#${subId}`,
      SK: "META",
      GSI1PK: `CORRIDOR#${corridorId}`,
      GSI1SK: `SUB#${subId}`,
      subscriptionId: subId,
      corridorId,
      endpoint,
      p256dh: keys.p256dh,
      auth: keys.auth,
      language: i % 3 === 0 ? "hi-IN" : "en-IN",
      minSeverity: "PATCHY_FOG",
      enabled: true,
      managementCredentialHash: "0".repeat(64),
      revision: 1,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      expiresAtMs,
      expiresAt,
    });
  }
}

async function runSingleWorkload(size, trials = 3, mockLatencyMs = 2) {
  const trialStats = [];

  for (let t = 0; t < trials; t += 1) {
    const nowMs = 1_766_025_600_000 + t * 200_000;
    const { store, counts } = createCountingStore();
    const config = loadConfig({
      NOTIFICATIONS_ENABLED: "true",
      MOCK_WEBPUSH: "true",
      MAX_SUBSCRIBERS_PER_BATCH: String(Math.min(500, size)),
      DELIVERY_CONCURRENCY: "10",
      VAPID_SUBJECT: "mailto:impact-titans@example.com",
    });

    const segTable = store.getTableMap(config.segmentTableName);
    const evtId = buildExpectedEventId({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      stateVersion: 2 + t,
      resetGeneration: 0,
      newState: "PILEUP_RISK",
    });
    const event = {
      schemaVersion: "1.0",
      eventType: "HAZARD_STATE_CHANGED",
      eventId: evtId,
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      kmMarker: 42.5,
      previousState: "CLEAR",
      newState: "PILEUP_RISK",
      consensusScore: 0.89,
      activeVehicles: 3,
      recommendedSpeedKmph: 25,
      stateVersion: 2 + t,
      transitionVersion: 1 + t,
      resetGeneration: 0,
      occurredAtMs: nowMs,
      expiresAtMs: nowMs + 180_000,
      simulation: true,
      notificationEligible: true,
      telemetryTrustTier: "TRUSTED_SIMULATOR",
    };

    segTable.set("CORRIDOR#yamuna-expressway:::META#LIFECYCLE", {
      PK: "CORRIDOR#yamuna-expressway",
      SK: LIFECYCLE_SK,
      corridorId: "yamuna-expressway",
      resetGeneration: 0,
      resetInProgress: false,
    });
    segTable.set("CORRIDOR#yamuna-expressway:::GH#ttp0sb", {
      PK: "CORRIDOR#yamuna-expressway",
      SK: "GH#ttp0sb",
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PILEUP_RISK",
      trustedState: "PILEUP_RISK",
      transitionVersion: 1 + t,
      trustedTransitionVersion: 1 + t,
      lastEventId: evtId,
      trustedEventId: evtId,
      resetGeneration: 0,
      trustedOrigin: true,
    });

    seedSubscribers(store, config, "yamuna-expressway", size, nowMs);

    // Component micro-timings
    const valStart = performance.now();
    validateHazardEvent(event, { nowMs });
    const validationMs = performance.now() - valStart;

    const queryStart = performance.now();
    await queryCorridorSubscribersPaginated(store, config, "yamuna-expressway", {
      nowMs,
      limit: Math.min(500, size),
    });
    const queryMs = performance.now() - queryStart;

    const payloadStart = performance.now();
    buildNotificationPayload(event, "hi-IN");
    const payloadGenMs = performance.now() - payloadStart;

    // Reset counts for actual paginated dispatcher execution
    Object.keys(counts).forEach((k) => {
      counts[k] = 0;
    });

    const cooldownStart = performance.now();
    await acquireSegmentCooldownLock(
      store,
      config,
      { ...event, geohash: "zzprbe", eventId: evtId + "-probe" },
      { nowMs }
    );
    const cooldownMs = performance.now() - cooldownStart;

    const leaseStart = performance.now();
    await acquireSubscriberLease(store, config, {
      eventId: evtId + "-probe",
      subscriptionId: "probe",
      corridorId: event.corridorId,
      geohash: event.geohash,
      hazardState: event.newState,
      stateVersion: event.stateVersion,
      transitionVersion: event.transitionVersion,
      resetGeneration: event.resetGeneration,
      eventExpiresAtMs: event.expiresAtMs,
      nowMs,
    });
    const leaseMs = performance.now() - leaseStart;

    Object.keys(counts).forEach((k) => {
      counts[k] = 0;
    });

    let activeInFlight = 0;
    let peakConcurrency = 0;
    const perSendDurations = [];
    let callIdx = 0;

    const transport = {
      async sendNotification() {
        callIdx += 1;
        const myIdx = callIdx;
        activeInFlight += 1;
        if (activeInFlight > peakConcurrency) peakConcurrency = activeInFlight;
        const sStart = performance.now();
        await new Promise((r) => setTimeout(r, mockLatencyMs));
        perSendDurations.push(performance.now() - sStart);
        activeInFlight -= 1;
        // Inject 2% transient 503 failure on first attempt for realistic retry measurement
        if (myIdx % 50 === 0) {
          const e = new Error("Mock 503");
          e.statusCode = 503;
          throw e;
        }
        return { statusCode: 201, headers: {} };
      },
    };

    const heapBefore = process.memoryUsage().heapUsed;
    const dispStart = performance.now();
    let exclusiveStartKey = undefined;
    let pages = 0;
    const aggregated = {
      eligibleSubscriptions: 0,
      attempted: 0,
      sent: 0,
      duplicateSuppressed: 0,
      expiredBeforeSend: 0,
      retryableFailures: 0,
      permanentFailures: 0,
    };

    // Paginate through all seeded batches (reflects 500/page maxSubscribersPerBatch limit)
    do {
      pages += 1;
      const res = await dispatchHazardNotifications(event, null, {
        config,
        ddbClient: store,
        transport,
        exclusiveStartKey,
        nowFn: () => nowMs + 1000,
        sleepFn: async () => {},
      });
      aggregated.eligibleSubscriptions += res.metrics.eligibleSubscriptions;
      aggregated.attempted += res.metrics.attempted;
      aggregated.sent += res.metrics.sent;
      aggregated.duplicateSuppressed += res.metrics.duplicateSuppressed;
      aggregated.expiredBeforeSend += res.metrics.expiredBeforeSend;
      aggregated.retryableFailures += res.metrics.retryableFailures;
      aggregated.permanentFailures += res.metrics.permanentFailures;
      exclusiveStartKey = res.lastEvaluatedKey || undefined;
    } while (exclusiveStartKey);

    const totalDispatchMs = performance.now() - dispStart;
    const heapAfter = process.memoryUsage().heapUsed;

    perSendDurations.sort((a, b) => a - b);
    trialStats.push({
      totalDispatchMs: Number(totalDispatchMs.toFixed(2)),
      validationMs: Number(validationMs.toFixed(3)),
      queryMs: Number(queryMs.toFixed(3)),
      cooldownMs: Number(cooldownMs.toFixed(3)),
      leaseMs: Number(leaseMs.toFixed(3)),
      payloadGenMs: Number(payloadGenMs.toFixed(3)),
      throughputSubsPerSec: Number(((size * 1000) / Math.max(1, totalDispatchMs)).toFixed(1)),
      p50SendMs: percentile(perSendDurations, 50),
      p95SendMs: percentile(perSendDurations, 95),
      p99SendMs: percentile(perSendDurations, 99),
      peakConcurrency,
      pagesRequired: pages,
      heapDeltaKb: Number(((heapAfter - heapBefore) / 1024).toFixed(1)),
      rssMb: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
      ddbOps: { ...counts },
      totalDdbOps: Object.values(counts).reduce((a, b) => a + b, 0),
      ...aggregated,
      retriesObserved: aggregated.attempted - aggregated.sent - aggregated.permanentFailures,
    });
  }

  const totalDurations = trialStats.map((r) => r.totalDispatchMs).sort((a, b) => a - b);
  return {
    subscriptionCount: size,
    trials,
    mockLatencyMs,
    summary: {
      p50DispatchMs: percentile(totalDurations, 50),
      p95DispatchMs: percentile(totalDurations, 95),
      p99DispatchMs: percentile(totalDurations, 99),
      avgThroughputSubsPerSec: Number(
        (
          trialStats.reduce((a, b) => a + b.throughputSubsPerSec, 0) / trials
        ).toFixed(1)
      ),
    },
    lastTrial: trialStats[trialStats.length - 1],
  };
}

async function main() {
  const results = [];
  for (const size of [10, 100, 1000]) {
    results.push(await runSingleWorkload(size, size === 1000 ? 3 : 5, 2));
  }
  console.log(
    JSON.stringify(
      {
        runtime: process.version,
        platform: process.platform,
        note: "Local loopback InMemoryDynamoStore + MockWebPushTransport benchmark (not AWS production latency).",
        workloads: results,
      },
      null,
      2
    )
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { runSingleWorkload };
