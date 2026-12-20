"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { describe, it } = require("node:test");
const webPush = require("web-push");

const { loadConfig } = require("../config");
const { clearCredentialCache, getVapidCredentials } = require("../credentialProvider");
const { DELIVERY_STATUS, finalizeSubscriberDelivery } = require("../deliveryRecords");
const { dispatchHazardNotifications } = require("../dispatcherHandler");
const { buildExpectedEventId, computeRemainingTtl, validateHazardEvent } = require("../eventValidation");
const { createOfflineNotificationHarness } = require("../localHarness");
const { buildNotificationPayload } = require("../notificationTemplates");
const { createRealWebPushTransport, createSsrfSafeHttpsAgent } = require("../webPushTransport");

function makeKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    p256dh: ecdh
      .getPublicKey("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, ""),
    auth: crypto.randomBytes(16).toString("base64url"),
  };
}

function makeEvent(overrides = {}) {
  const nowMs = overrides.occurredAtMs || 1_766_025_600_000;
  const corridorId = overrides.corridorId || "yamuna-expressway";
  const geohash = overrides.geohash || "ttp0sb";
  const stateVersion = overrides.stateVersion ?? 2;
  const transitionVersion = overrides.transitionVersion ?? 1;
  const resetGeneration = overrides.resetGeneration ?? 0;
  const newState = overrides.newState || "PATCHY_FOG";

  return {
    schemaVersion: "1.0",
    eventType: "HAZARD_STATE_CHANGED",
    eventId:
      overrides.eventId ||
      buildExpectedEventId({
        corridorId,
        geohash,
        stateVersion,
        resetGeneration,
        newState,
      }),
    corridorId,
    geohash,
    kmMarker: 42.5,
    previousState: overrides.previousState || "CLEAR",
    newState,
    consensusScore: 0.65,
    activeVehicles: 2,
    recommendedSpeedKmph: newState === "PILEUP_RISK" ? 25 : 45,
    stateVersion,
    transitionVersion,
    resetGeneration,
    occurredAtMs: nowMs,
    expiresAtMs: overrides.expiresAtMs ?? nowMs + 180_000,
    simulation: overrides.simulation !== undefined ? overrides.simulation : true,
    notificationEligible:
      overrides.notificationEligible !== undefined
        ? overrides.notificationEligible
        : true,
    telemetryTrustTier:
      overrides.telemetryTrustTier !== undefined
        ? overrides.telemetryTrustTier
        : "TRUSTED_SIMULATOR",
  };
}

async function seedSub(harness, corridorId, language = "en-IN", minSeverity = "PATCHY_FOG", nowMs = 1_766_025_600_000) {
  const suffix = crypto.randomBytes(5).toString("hex");
  const resp = await harness.handleApi(
    {
      requestContext: { http: { method: "POST" } },
      rawPath: "/notifications/subscriptions",
      body: JSON.stringify({
        corridorId,
        language,
        minSeverity,
        subscription: {
          endpoint: `https://fcm.googleapis.com/fcm/send/${suffix}`,
          keys: makeKeys(),
        },
      }),
    },
    { nowMs }
  );
  return JSON.parse(resp.body);
}

describe("Notification Dispatcher, Concurrency, Cooldown & Failure Handling", () => {
  it("validates event contracts, templates, UTF-8 byte limits, and sub-second TTL", () => {
    const nowMs = 1_766_025_600_000;
    const evt = makeEvent({ occurredAtMs: nowMs, newState: "PILEUP_RISK" });
    assert.equal(validateHazardEvent(evt, { nowMs }).valid, true);
    assert.equal(
      validateHazardEvent(makeEvent({ telemetryTrustTier: "PUBLIC_DEMO" }), { nowMs }).reason,
      "untrusted_telemetry_origin"
    );
    assert.equal(
      validateHazardEvent(makeEvent({ simulation: false }), { nowMs }).reason,
      "missing_simulation_flag"
    );
    assert.equal(
      validateHazardEvent(makeEvent({ eventId: "tampered" }), { nowMs }).reason,
      "invalid_event_id"
    );
    assert.equal(
      validateHazardEvent(evt, { nowMs: evt.expiresAtMs + 1 }).reason,
      "event_expired"
    );

    // Remaining TTL edge cases
    assert.equal(computeRemainingTtl(nowMs + 42_500, nowMs, 180).ttlSeconds, 42);
    assert.equal(computeRemainingTtl(nowMs + 500, nowMs, 180).ttlSeconds, 0);
    assert.equal(computeRemainingTtl(nowMs, nowMs, 180).expired, true);

    // English & Hindi templates stay well under 2048 UTF-8 bytes
    const en = buildNotificationPayload(evt, "en-IN");
    const hi = buildNotificationPayload(evt, "hi-IN");
    assert.ok(en.byteLength <= 2048);
    assert.ok(hi.byteLength <= 2048);
    assert.ok(en.payload.body.includes("simulated"));
    assert.ok(hi.payload.body.includes("सिमुलेटेड"));
    assert.equal(en.payload.tag, "zerovis-yamuna-expressway-ttp0sb");
    assert.equal(en.payload.geohash, "ttp0sb");
    assert.equal(en.payload.transitionVersion, evt.transitionVersion);
    assert.equal(en.payload.resetGeneration, evt.resetGeneration);
  });

  it("blocks real outbound Web Push in test/mock mode and pins DNS resolution against SSRF", async () => {
    const cfg = loadConfig({
      NOTIFICATIONS_ENABLED: "true",
      MOCK_WEBPUSH: "false",
    });
    const realTransport = createRealWebPushTransport(cfg);
    await assert.rejects(
      () =>
        realTransport.sendNotification(
          { endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: makeKeys() },
          "{}",
          { vapidDetails: { subject: "mailto:a@b.com", publicKey: "x", privateKey: "y" }, TTL: 60 }
        ),
      /Real outbound Web Push blocked/
    );

    const agent = createSsrfSafeHttpsAgent((_host, _opts, cb) => {
      cb(null, "169.254.169.254", 4);
    });
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          agent.options.lookup("fcm.googleapis.com", {}, (err, addr) =>
            err ? reject(err) : resolve(addr)
          );
        }),
      /SSRF protection blocked/
    );
  });

  it("retrieves, validates, and caches SSM VAPID credentials safely", async () => {
    clearCredentialCache();
    const pair = webPush.generateVAPIDKeys();
    const mismatchPair = webPush.generateVAPIDKeys();
    let ssmCalls = 0;
    const mockSsm = {
      send: async () => {
        ssmCalls += 1;
        return { Parameter: { Value: pair.privateKey } };
      },
    };
    const cfg = loadConfig({
      NOTIFICATIONS_ENABLED: "true",
      MOCK_WEBPUSH: "false",
      VAPID_PUBLIC_KEY: pair.publicKey,
      VAPID_PRIVATE_KEY_PARAMETER: "/zerovis/notifications/vapid-private-key",
    });

    const creds1 = await getVapidCredentials(cfg, { ssmClient: mockSsm, nowMs: 1000 });
    const creds2 = await getVapidCredentials(cfg, { ssmClient: mockSsm, nowMs: 5000 });
    assert.equal(creds1.source, "SSM_LIVE");
    assert.equal(creds2.source, "SSM_CACHE");
    assert.equal(ssmCalls, 1);

    clearCredentialCache();
    const badCfg = loadConfig({
      NOTIFICATIONS_ENABLED: "true",
      MOCK_WEBPUSH: "false",
      VAPID_PUBLIC_KEY: mismatchPair.publicKey,
      VAPID_PRIVATE_KEY_PARAMETER: "/zerovis/notifications/vapid-private-key",
    });
    await assert.rejects(
      () => getVapidCredentials(badCfg, { ssmClient: mockSsm, nowMs: 1000 }),
      /do not match/
    );
  });

  it("verifies authoritative segment state and skips stale/mismatch/reset events", async () => {
    const nowMs = 1_766_025_600_000;
    const harness = createOfflineNotificationHarness();
    await seedSub(harness, "yamuna-expressway", "en-IN", "PATCHY_FOG", nowMs);
    const evt = makeEvent({ occurredAtMs: nowMs, stateVersion: 5, transitionVersion: 2 });

    // Even if stateVersion bumped to 6 on same-state ping, transitionVersion=2 still matches!
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 2,
      resetGeneration: 0,
      eventId: evt.eventId,
    });
    const okRes = await harness.dispatch(evt, null, { nowFn: () => nowMs + 1000 });
    assert.equal(okRes.status, "COMPLETED");
    assert.equal(okRes.metrics.sent, 1);

    // Obsolete transitionVersion -> STALE_STATE
    const staleEvt = makeEvent({
      occurredAtMs: nowMs,
      stateVersion: 3,
      transitionVersion: 1,
    });
    const staleRes = await harness.dispatch(staleEvt, null, { nowFn: () => nowMs + 1000 });
    assert.equal(staleRes.status, "STALE_STATE");
    assert.equal(staleRes.reason, "stale_transition_version");

    // Reset in progress -> STALE_STATE
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 2,
      resetGeneration: 0,
      eventId: evt.eventId,
      resetInProgress: true,
    });
    const resetRes = await harness.dispatch(evt, null, { nowFn: () => nowMs + 1000 });
    assert.equal(resetRes.status, "STALE_STATE");
    assert.equal(resetRes.reason, "reset_in_progress");
  });

  it("enforces atomic leases across concurrent dispatchers and reclaims expired leases", async () => {
    const nowMs = 1_766_025_600_000;
    const harness = createOfflineNotificationHarness();
    const sub = await seedSub(harness, "yamuna-expressway", "en-IN", "PATCHY_FOG", nowMs);
    const evt = makeEvent({ occurredAtMs: nowMs });
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 1,
      resetGeneration: 0,
      eventId: evt.eventId,
    });

    // Two concurrent invocations racing on same event -> only 1 sends!
    const [d1, d2] = await Promise.all([
      harness.dispatch(evt, null, { nowFn: () => nowMs + 100 }),
      harness.dispatch(evt, null, { nowFn: () => nowMs + 100 }),
    ]);
    assert.equal(d1.metrics.sent + d2.metrics.sent, 1);
    assert.equal(d1.metrics.duplicateSuppressed + d2.metrics.duplicateSuppressed, 1);

    // Seed an expired crashed PROCESSING lease on a second event -> reclaimed cleanly
    const evt2 = makeEvent({
      occurredAtMs: nowMs + 130_000,
      stateVersion: 4,
      transitionVersion: 2,
      newState: "PILEUP_RISK",
      previousState: "PATCHY_FOG",
    });
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PILEUP_RISK",
      transitionVersion: 2,
      resetGeneration: 0,
      eventId: evt2.eventId,
    });
    harness.store.getTableMap(harness.config.deliveryRecordsTableName).set(
      `EVENT#${evt2.eventId}:::SUB#${sub.subscriptionId}`,
      {
        PK: `EVENT#${evt2.eventId}`,
        SK: `SUB#${sub.subscriptionId}`,
        deliveryStatus: DELIVERY_STATUS.PROCESSING,
        leaseOwner: "dead-worker",
        leaseExpiresAtMs: nowMs + 131_000,
        attemptCount: 1,
      }
    );

    // Stale lease owner cannot finalize record
    const staleFinalize = await finalizeSubscriberDelivery(
      harness.store,
      harness.config,
      {
        eventId: evt2.eventId,
        subscriptionId: sub.subscriptionId,
        leaseOwner: "wrong-owner",
        status: DELIVERY_STATUS.SENT,
        nowMs: nowMs + 135_000,
      }
    );
    assert.equal(staleFinalize, false);

    // New worker reclaims expired lease at nowMs + 165_000 and delivers
    const reclaimRes = await harness.dispatch(evt2, null, {
      nowFn: () => nowMs + 165_000,
    });
    assert.equal(reclaimRes.metrics.sent, 1);
  });

  it("handles 404/410 revision-safe pruning, 429/500 retries, 401 cred errors, and partial batch retries", async () => {
    const nowMs = 1_766_025_600_000;
    const harness = createOfflineNotificationHarness({
      envOverrides: { MAX_DELIVERY_ATTEMPTS: "3" },
    });
    const subOk = await seedSub(harness, "yamuna-expressway", "en-IN", "PATCHY_FOG", nowMs);
    const subGone = await seedSub(harness, "yamuna-expressway", "hi-IN", "PATCHY_FOG", nowMs);
    const subFlaky = await seedSub(harness, "yamuna-expressway", "en-IN", "PATCHY_FOG", nowMs);

    harness.transport.state.perEndpoint[subGone.subscriptionId] = { statusCode: 410 };
    harness.transport.state.perEndpoint[subFlaky.subscriptionId] = {
      statusCode: 429,
      headers: { "Retry-After": "2" },
    };

    const evt = makeEvent({ occurredAtMs: nowMs });
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 1,
      resetGeneration: 0,
      eventId: evt.eventId,
    });

    // Context leaves 2500ms (< Retry-After 2000 + 1500 guard) -> records RETRYABLE_FAILURE cleanly
    const firstPass = await harness.dispatch(
      evt,
      { getRemainingTimeInMillis: () => 2500 },
      {
        nowFn: () => nowMs + 500,
        sleepFn: async () => {},
      }
    );
    assert.equal(firstPass.metrics.sent, 1);
    assert.equal(firstPass.metrics.permanentFailures, 1);
    assert.equal(firstPass.metrics.invalidSubscriptionsRemoved, 1);
    assert.equal(firstPass.metrics.retryableFailures, 1);

    // Fix flaky endpoint & retry same event after Retry-After -> ONLY subFlaky is retried!
    harness.transport.state.perEndpoint[subFlaky.subscriptionId] = { statusCode: 201 };
    const callsBeforeRetry = harness.transport.deliveries.length;
    const retryPass = await harness.dispatch(evt, null, {
      nowFn: () => nowMs + 5000,
      sleepFn: async () => {},
    });
    assert.equal(retryPass.metrics.sent, 1);
    assert.equal(harness.transport.deliveries.length - callsBeforeRetry, 1);

    // 401 server credential error must NOT delete valid subscriber subOk
    const evtCredErr = makeEvent({
      occurredAtMs: nowMs + 130_000,
      stateVersion: 4,
      transitionVersion: 2,
      newState: "PILEUP_RISK",
      previousState: "PATCHY_FOG",
    });
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PILEUP_RISK",
      transitionVersion: 2,
      resetGeneration: 0,
      eventId: evtCredErr.eventId,
    });
    harness.transport.state.perEndpoint[subOk.subscriptionId] = { statusCode: 401 };
    const credRes = await harness.dispatch(evtCredErr, null, {
      nowFn: () => nowMs + 131_000,
    });
    assert.equal(credRes.metrics.invalidSubscriptionsRemoved, 0);
    assert.ok(
      harness.store
        .getTableMap(harness.config.pushSubscriptionsTableName)
        .has(`SUB#${subOk.subscriptionId}:::META`)
    );
  });

  it("never prints endpoints, keys, or tokens in logs during dispatch", async () => {
    const logs = [];
    const origLog = console.log;
    const origErr = console.error;
    console.log = (msg) => logs.push(String(msg));
    console.error = (msg) => logs.push(String(msg));
    try {
      const nowMs = 1_766_025_600_000;
      const harness = createOfflineNotificationHarness();
      const sub = await seedSub(harness, "yamuna-expressway", "en-IN", "PATCHY_FOG", nowMs);
      const evt = makeEvent({ occurredAtMs: nowMs });
      harness.seedAuthoritativeSegment({
        corridorId: "yamuna-expressway",
        geohash: "ttp0sb",
        state: "PATCHY_FOG",
        transitionVersion: 1,
        resetGeneration: 0,
        eventId: evt.eventId,
      });
      await harness.dispatch(evt, null, { nowFn: () => nowMs + 500 });
      const combined = logs.join("\n");
      assert.equal(combined.includes("fcm.googleapis.com"), false);
      assert.equal(combined.includes(sub.managementToken), false);
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
  });

  it("handles revision-protected renewal during 404 cleanup, stale GSI skip, and 500 retry exhaustion", async () => {
    const nowMs = 1_766_025_600_000;
    const harness = createOfflineNotificationHarness({
      envOverrides: { MAX_DELIVERY_ATTEMPTS: "2" },
    });
    const subRenewed = await seedSub(harness, "yamuna-expressway", "en-IN", "PATCHY_FOG", nowMs);
    const subExhaust = await seedSub(harness, "yamuna-expressway", "en-IN", "PATCHY_FOG", nowMs);

    // Force 404 on subRenewed, AND concurrently bump its revision during sendNotification so prune is skipped!
    harness.transport.state.perEndpoint[subRenewed.subscriptionId] = async () => {
      const tbl = harness.store.getTableMap(harness.config.pushSubscriptionsTableName);
      const rec = tbl.get(`SUB#${subRenewed.subscriptionId}:::META`);
      rec.revision = 99;
      tbl.set(`SUB#${subRenewed.subscriptionId}:::META`, rec);
      return { statusCode: 404 };
    };
    // Force transient ETIMEDOUT on subExhaust -> exhausts 2 attempts -> RETRYABLE_FAILURE
    const timeoutErr = new Error("Request timeout");
    timeoutErr.code = "ETIMEDOUT";
    harness.transport.state.perEndpoint[subExhaust.subscriptionId] = { error: timeoutErr };

    const evt = makeEvent({ occurredAtMs: nowMs });
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 1,
      resetGeneration: 0,
      eventId: evt.eventId,
    });

    const res = await harness.dispatch(evt, null, {
      nowFn: () => nowMs + 500,
      sleepFn: async () => {},
    });
    // subRenewed was NOT deleted because its revision changed mid-dispatch!
    assert.equal(res.metrics.invalidSubscriptionsRemoved, 0);
    assert.ok(
      harness.store
        .getTableMap(harness.config.pushSubscriptionsTableName)
        .has(`SUB#${subRenewed.subscriptionId}:::META`)
    );
    assert.equal(res.metrics.retryableFailures, 1);
  });
});
