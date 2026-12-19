"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { describe, it } = require("node:test");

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

describe("Stage N2B End-to-End Mocked Notification Scenario", () => {
  it("executes the complete 24-step subscriber, escalation, cooldown, expiry, reset, and feature-flag lifecycle", async () => {
    const baseMs = 1_766_025_600_000;
    const harness = createOfflineNotificationHarness();

    // 1-3: Register English & Hindi subs for corridor A (yamuna-expressway) and 1 sub for corridor B (nh-44)
    const createSub = async (corridorId, language, suffix) => {
      const r = await harness.handleApi(
        {
          requestContext: { http: { method: "POST" } },
          rawPath: "/notifications/subscriptions",
          body: JSON.stringify({
            corridorId,
            language,
            minSeverity: "PATCHY_FOG",
            subscription: {
              endpoint: `https://fcm.googleapis.com/fcm/send/${suffix}`,
              keys: makeKeys(),
            },
          }),
        },
        { nowMs: baseMs }
      );
      assert.equal(r.statusCode, 201);
      return JSON.parse(r.body);
    };

    const subEnA = await createSub("yamuna-expressway", "en-IN", "sub-en-a");
    const subHiA = await createSub("yamuna-expressway", "hi-IN", "sub-hi-a");
    const subB = await createSub("nh-44", "en-IN", "sub-en-b");

    // 4-11: Trusted CLEAR -> PATCHY_FOG on corridor A -> localized delivery to A only
    const evt1 = {
      schemaVersion: "1.0",
      eventType: "HAZARD_STATE_CHANGED",
      eventId: buildExpectedEventId({
        corridorId: "yamuna-expressway",
        geohash: "ttp0sb",
        stateVersion: 2,
        resetGeneration: 0,
        newState: "PATCHY_FOG",
      }),
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      kmMarker: 42.5,
      previousState: "CLEAR",
      newState: "PATCHY_FOG",
      consensusScore: 0.62,
      activeVehicles: 2,
      recommendedSpeedKmph: 45,
      stateVersion: 2,
      transitionVersion: 1,
      resetGeneration: 0,
      occurredAtMs: baseMs,
      expiresAtMs: baseMs + 180_000,
      simulation: true,
      notificationEligible: true,
      telemetryTrustTier: "TRUSTED_SIMULATOR",
    };
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 1,
      resetGeneration: 0,
      eventId: evt1.eventId,
    });

    const d1 = await harness.dispatch(evt1, null, { nowFn: () => baseMs + 2000 });
    assert.equal(d1.status, "COMPLETED");
    assert.equal(d1.metrics.sent, 2);
    const langsSent = harness.transport.deliveries.map((d) => d.language).sort();
    assert.deepEqual(langsSent, ["en-IN", "hi-IN"]);
    assert.equal(
      harness.transport.deliveries.some((d) => d.subscriptionId === subB.subscriptionId),
      false
    );

    // 12-13: Replay exact same event -> duplicate suppression (0 new sends)
    const d1Replay = await harness.dispatch(evt1, null, { nowFn: () => baseMs + 5000 });
    assert.equal(d1Replay.metrics.sent, 0);
    assert.equal(d1Replay.metrics.duplicateSuppressed, 2);

    // Verify new equivalent-severity event within 120s cooldown is suppressed
    const evt1Dup = {
      ...evt1,
      stateVersion: 3,
      transitionVersion: 2,
      occurredAtMs: baseMs + 15_000,
      expiresAtMs: baseMs + 195_000,
      eventId: buildExpectedEventId({
        corridorId: "yamuna-expressway",
        geohash: "ttp0sb",
        stateVersion: 3,
        resetGeneration: 0,
        newState: "PATCHY_FOG",
      }),
    };
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 2,
      resetGeneration: 0,
      eventId: evt1Dup.eventId,
    });
    const dCooldown = await harness.dispatch(evt1Dup, null, {
      nowFn: () => baseMs + 16_000,
    });
    assert.equal(dCooldown.status, "SUPPRESSED_BY_COOLDOWN");

    // 14-15: PATCHY_FOG -> PILEUP_RISK within 120s bypasses lower cooldown!
    const evt2 = {
      ...evt1,
      previousState: "PATCHY_FOG",
      newState: "PILEUP_RISK",
      recommendedSpeedKmph: 25,
      stateVersion: 4,
      transitionVersion: 3,
      occurredAtMs: baseMs + 20_000,
      expiresAtMs: baseMs + 200_000,
      eventId: buildExpectedEventId({
        corridorId: "yamuna-expressway",
        geohash: "ttp0sb",
        stateVersion: 4,
        resetGeneration: 0,
        newState: "PILEUP_RISK",
      }),
    };
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PILEUP_RISK",
      transitionVersion: 3,
      resetGeneration: 0,
      eventId: evt2.eventId,
    });
    const d2 = await harness.dispatch(evt2, null, { nowFn: () => baseMs + 21_000 });
    assert.equal(d2.metrics.sent, 2);

    // 16-17: Expired event -> 0 outbound attempts
    const callsBeforeExpired = harness.transport.deliveries.length;
    const dExp = await harness.dispatch(evt2, null, {
      nowFn: () => evt2.expiresAtMs + 1000,
    });
    assert.equal(dExp.status, "EXPIRED");
    assert.equal(harness.transport.deliveries.length, callsBeforeExpired);

    // 18-20: Simulated corridor reset -> replay old generation -> stale rejection
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "CLEAR",
      transitionVersion: 0,
      resetGeneration: 1,
      eventId: null,
      trustedOrigin: false,
    });
    const dOldGen = await harness.dispatch(evt2, null, { nowFn: () => baseMs + 30_000 });
    assert.equal(dOldGen.status, "STALE_STATE");
    assert.equal(dOldGen.reason, "obsolete_reset_generation");

    // 21-22: Disable subscription subHiA via PATCH -> only subEnA receives post-reset event
    const patchDisable = await harness.handleApi(
      {
        requestContext: { http: { method: "PATCH" } },
        rawPath: `/notifications/subscriptions/${subHiA.subscriptionId}`,
        pathParameters: { subscriptionId: subHiA.subscriptionId },
        headers: { "X-Subscription-Token": subHiA.managementToken },
        body: JSON.stringify({ enabled: false, renew: false }),
      },
      { nowMs: baseMs + 35_000 }
    );
    assert.equal(patchDisable.statusCode, 200);

    const evtPostReset = {
      ...evt1,
      resetGeneration: 1,
      stateVersion: 2,
      transitionVersion: 1,
      occurredAtMs: baseMs + 40_000,
      expiresAtMs: baseMs + 220_000,
      eventId: buildExpectedEventId({
        corridorId: "yamuna-expressway",
        geohash: "ttp0sb",
        stateVersion: 2,
        resetGeneration: 1,
        newState: "PATCHY_FOG",
      }),
    };
    harness.seedAuthoritativeSegment({
      corridorId: "yamuna-expressway",
      geohash: "ttp0sb",
      state: "PATCHY_FOG",
      transitionVersion: 1,
      resetGeneration: 1,
      eventId: evtPostReset.eventId,
      trustedOrigin: true,
    });
    const dPostReset = await harness.dispatch(evtPostReset, null, {
      nowFn: () => baseMs + 41_000,
    });
    assert.equal(dPostReset.metrics.sent, 1);

    // 23-24: Feature flag disabled -> zero delivery
    const disabledHarness = createOfflineNotificationHarness({
      store: harness.store,
      transport: harness.transport,
      envOverrides: { NOTIFICATIONS_ENABLED: "false", MOCK_WEBPUSH: "true" },
    });
    const dDisabled = await disabledHarness.dispatch(evtPostReset, null, {
      nowFn: () => baseMs + 42_000,
    });
    assert.equal(dDisabled.status, "DISABLED");
    assert.equal(dDisabled.metrics.sent, 0);

    // Inspect sanitized delivery records -> zero secrets present
    const recordsText = JSON.stringify(harness.listSanitizedDeliveryRecords());
    assert.equal(recordsText.includes("fcm.googleapis.com"), false);
    assert.equal(recordsText.includes(subEnA.managementToken), false);
  });
});
