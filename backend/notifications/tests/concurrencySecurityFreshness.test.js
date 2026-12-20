"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { describe, it } = require("node:test");

const { loadConfig } = require("../config");
const { DELIVERY_STATUS } = require("../deliveryRecords");
const {
  classifyPushError,
  dispatchHazardNotifications,
  verifyAuthoritativeSegmentState,
} = require("../dispatcherHandler");
const {
  isAllowedPushHostname,
  isPrivateOrDisallowedIp,
  validatePushEndpoint,
  verifyEndpointDnsPublic,
} = require("../endpointValidation");
const { buildExpectedEventId } = require("../eventValidation");
const { createOfflineNotificationHarness } = require("../localHarness");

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
    eventId: buildExpectedEventId({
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
    consensusScore: 0.72,
    activeVehicles: 2,
    recommendedSpeedKmph: newState === "PILEUP_RISK" ? 25 : 45,
    stateVersion,
    transitionVersion,
    resetGeneration,
    occurredAtMs: nowMs,
    expiresAtMs: nowMs + 180_000,
    simulation: true,
    notificationEligible: true,
    telemetryTrustTier: "TRUSTED_SIMULATOR",
  };
}

async function seedSub(harness, corridorId = "yamuna-expressway", nowMs = 1_766_025_600_000) {
  const suffix = crypto.randomBytes(5).toString("hex");
  const resp = await harness.handleApi(
    {
      requestContext: { http: { method: "POST" } },
      rawPath: "/notifications/subscriptions",
      body: JSON.stringify({
        corridorId,
        language: "en-IN",
        minSeverity: "PATCHY_FOG",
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

describe("Stage N4 Concurrency, Freshness, Lease, Error Matrix & SSRF Security", () => {
  it("verifies trusted-domain fields independently of public display state overrides", async () => {
    const baseMs = 1_766_025_600_000;
    const harness = createOfflineNotificationHarness();
    const evt = makeEvent({ occurredAtMs: baseMs, newState: "PATCHY_FOG", stateVersion: 2, transitionVersion: 1 });
    const segTable = harness.store.getTableMap(harness.config.segmentTableName);
    segTable.set("CORRIDOR#yamuna-expressway:::META#LIFECYCLE", {
      PK: "CORRIDOR#yamuna-expressway",
      SK: "META#LIFECYCLE",
      resetGeneration: 0,
      resetInProgress: false,
    });
    // Public display escalated to PILEUP_RISK, while trusted domain remains PATCHY_FOG
    segTable.set("CORRIDOR#yamuna-expressway:::GH#ttp0sb", {
      PK: "CORRIDOR#yamuna-expressway",
      SK: "GH#ttp0sb",
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PILEUP_RISK",
      transitionVersion: 2,
      lastEventId: "yamuna-expressway#ttp0sb#v3#g0#PILEUP_RISK",
      trustedState: "PATCHY_FOG",
      trustedTransitionVersion: 1,
      trustedEventId: evt.eventId,
      resetGeneration: 0,
      trustedOrigin: true,
    });

    const check = await verifyAuthoritativeSegmentState(
      harness.store,
      harness.config,
      evt
    );
    assert.equal(check.ok, true);
  });

  it("aborts remaining subscribers when corridor resets mid-batch or mid-retry", async () => {
    const baseMs = 1_766_025_600_000;
    const harness = createOfflineNotificationHarness();
    await seedSub(harness, "yamuna-expressway", baseMs);
    await seedSub(harness, "yamuna-expressway", baseMs);
    await seedSub(harness, "yamuna-expressway", baseMs);

    const evt = makeEvent({ occurredAtMs: baseMs });
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 1,
      resetGeneration: 0,
      eventId: evt.eventId,
    });

    let sentCount = 0;
    const res = await dispatchHazardNotifications(evt, null, {
      config: loadConfig({
        NOTIFICATIONS_ENABLED: "true",
        MOCK_WEBPUSH: "true",
        DELIVERY_CONCURRENCY: "1",
      }),
      ddbClient: harness.store,
      nowFn: () => baseMs + 1000,
      freshnessCheckIntervalMs: 0,
      transport: {
        async sendNotification() {
          sentCount += 1;
          // Trigger reset immediately after 1st delivery!
          const segTable = harness.store.getTableMap(harness.config.segmentTableName);
          segTable.set("CORRIDOR#yamuna-expressway:::META#LIFECYCLE", {
            PK: "CORRIDOR#yamuna-expressway",
            SK: "META#LIFECYCLE",
            resetGeneration: 1,
            resetInProgress: false,
          });
          return { statusCode: 201, headers: {} };
        },
      },
    });

    assert.equal(sentCount, 1);
    assert.equal(res.metrics.sent, 1);
    assert.equal(res.metrics.abortedStaleState, 2);

    // Also test reset during retry backoff sleep
    const harnessRetry = createOfflineNotificationHarness();
    const s = await seedSub(harnessRetry, "yamuna-expressway", baseMs);
    const evt2 = makeEvent({ occurredAtMs: baseMs });
    harnessRetry.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 1,
      resetGeneration: 0,
      eventId: evt2.eventId,
    });
    let attempts = 0;
    const retryRes = await dispatchHazardNotifications(evt2, null, {
      config: loadConfig({
        NOTIFICATIONS_ENABLED: "true",
        MOCK_WEBPUSH: "true",
        MAX_DELIVERY_ATTEMPTS: "3",
      }),
      ddbClient: harnessRetry.store,
      nowFn: () => baseMs + 1000,
      sleepFn: async () => {
        const segTable = harnessRetry.store.getTableMap(harnessRetry.config.segmentTableName);
        segTable.set("CORRIDOR#yamuna-expressway:::META#LIFECYCLE", {
          PK: "CORRIDOR#yamuna-expressway",
          SK: "META#LIFECYCLE",
          resetGeneration: 1,
          resetInProgress: false,
        });
      },
      transport: {
        async sendNotification() {
          attempts += 1;
          const err = new Error("Service Unavailable");
          err.statusCode = 503;
          throw err;
        },
      },
    });
    assert.equal(attempts, 1);
    assert.equal(retryRes.metrics.abortedStaleState, 1);
    const rec = harnessRetry.store
      .getTableMap(harnessRetry.config.deliveryRecordsTableName)
      .get(`EVENT#${evt2.eventId}:::SUB#${s.subscriptionId}`);
    assert.equal(rec.deliveryStatus, DELIVERY_STATUS.SUPPRESSED);
  });

  it("enforces lease expiry guard and classifies full HTTP/network error matrix", async () => {
    assert.equal(classifyPushError({ statusCode: 400 }).kind, "PERMANENT_OTHER");
    assert.equal(classifyPushError({ statusCode: 401 }).kind, "CONFIG_ERROR");
    assert.equal(classifyPushError({ statusCode: 403 }).kind, "CONFIG_ERROR");
    assert.equal(classifyPushError({ statusCode: 404 }).kind, "PERMANENT_INVALID_SUB");
    assert.equal(classifyPushError({ statusCode: 410 }).kind, "PERMANENT_INVALID_SUB");
    assert.equal(classifyPushError({ statusCode: 429 }).kind, "RETRYABLE");
    assert.equal(classifyPushError({ statusCode: 500 }).kind, "RETRYABLE");
    assert.equal(classifyPushError({ statusCode: 503 }).kind, "RETRYABLE");
    assert.equal(classifyPushError({ code: "ETIMEDOUT" }).kind, "RETRYABLE");
    assert.equal(classifyPushError({ code: "EAI_AGAIN" }).kind, "RETRYABLE");

    const baseMs = 1_766_025_600_000;
    const harness = createOfflineNotificationHarness();
    await seedSub(harness, "yamuna-expressway", baseMs);
    const evt = makeEvent({ occurredAtMs: baseMs });
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 1,
      resetGeneration: 0,
      eventId: evt.eventId,
    });

    // Advance clock AFTER lease acquisition (checkNowMs at tick 7 sets leaseExpiresAtMs=checkNowMs+5000; tick 8 is attemptNowMs)
    let ticks = 0;
    const res = await dispatchHazardNotifications(evt, null, {
      config: loadConfig({
        NOTIFICATIONS_ENABLED: "true",
        MOCK_WEBPUSH: "true",
        LEASE_DURATION_MS: "5000",
      }),
      ddbClient: harness.store,
      nowFn: () => {
        ticks += 1;
        return ticks >= 8 ? baseMs + 10_000 : baseMs + 1000;
      },
      transport: {
        async sendNotification() {
          throw new Error("Should not send after lease expiry");
        },
      },
    });
    assert.equal(res.metrics.attempted, 0);
  });

  it("blocks private IPv4/IPv6/CGNAT ranges, subdomain spoofs, ports, and credentials", async () => {
    for (const badIp of [
      "::1",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "fe80::1",
      "fc00::1",
      "10.0.0.1",
      "172.16.0.5",
      "192.168.1.1",
      "100.64.0.1",
      "169.254.169.254",
    ]) {
      assert.equal(isPrivateOrDisallowedIp(badIp), true, `Expected blocked: ${badIp}`);
    }
    assert.equal(isPrivateOrDisallowedIp("142.250.193.106"), false);

    assert.equal(isAllowedPushHostname("fcm.googleapis.com"), true);
    assert.equal(isAllowedPushHostname("wns2-sn1.notify.windows.com"), true);
    assert.equal(isAllowedPushHostname("fcm.googleapis.com.evil.com"), false);
    assert.equal(isAllowedPushHostname("localhost"), false);

    assert.throws(() => validatePushEndpoint("https://user:pass@fcm.googleapis.com/fcm/send/1"));
    assert.throws(() => validatePushEndpoint("https://fcm.googleapis.com:8443/fcm/send/1"));
    assert.throws(() => validatePushEndpoint("https://142.250.193.106/fcm/send/1"));

    await assert.rejects(
      verifyEndpointDnsPublic("https://fcm.googleapis.com/fcm/send/x", async () => [
        { address: "::ffff:169.254.169.254", family: 6 },
      ])
    );
  });
});
