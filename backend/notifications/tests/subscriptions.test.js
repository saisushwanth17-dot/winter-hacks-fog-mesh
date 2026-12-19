"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { describe, it } = require("node:test");

const { loadConfig } = require("../config");
const { verifyEndpointDnsPublic } = require("../endpointValidation");
const { InMemoryDynamoStore } = require("../mockDynamoStore");
const { handleSubscriptionEvent } = require("../subscriptionHandler");

function makeKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const p256dh = ecdh
    .getPublicKey("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  const auth = crypto.randomBytes(16).toString("base64url");
  return { p256dh, auth };
}

function makeSubRequest(overrides = {}) {
  const suffix = overrides.suffix || crypto.randomBytes(6).toString("hex");
  return {
    corridorId: overrides.corridorId || "yamuna-expressway",
    minSeverity: overrides.minSeverity || "PATCHY_FOG",
    language: overrides.language || "en-IN",
    subscription: {
      endpoint:
        overrides.endpoint ||
        `https://fcm.googleapis.com/fcm/send/test-${suffix}`,
      keys: overrides.keys || makeKeys(),
    },
  };
}

function enabledConfig(extra = {}) {
  return loadConfig({
    NOTIFICATIONS_ENABLED: "true",
    MOCK_WEBPUSH: "true",
    VAPID_PUBLIC_KEY: makeKeys().p256dh,
    VAPID_SUBJECT: "mailto:impact-titans@example.com",
    ALLOWED_CORS_ORIGIN: "http://localhost:5173",
    ...extra,
  });
}

describe("Notification Subscription API & Security", () => {
  it("serves config safely for enabled and disabled states without leaking secrets", async () => {
    const store = new InMemoryDynamoStore();
    const disabledCfg = loadConfig({ NOTIFICATIONS_ENABLED: "false" });
    const resDisabled = await handleSubscriptionEvent(
      { requestContext: { http: { method: "GET" } }, rawPath: "/notifications/config" },
      null,
      { config: disabledCfg, ddbClient: store }
    );
    assert.equal(resDisabled.statusCode, 200);
    const bodyDisabled = JSON.parse(resDisabled.body);
    assert.equal(bodyDisabled.enabled, false);
    assert.equal(bodyDisabled.vapidPublicKey, null);
    assert.equal(bodyDisabled.simulation, true);

    const cfg = enabledConfig();
    const resEnabled = await handleSubscriptionEvent(
      { requestContext: { http: { method: "GET" } }, rawPath: "/notifications/config" },
      null,
      { config: cfg, ddbClient: store }
    );
    assert.equal(resEnabled.statusCode, 200);
    const bodyEnabled = JSON.parse(resEnabled.body);
    assert.equal(bodyEnabled.enabled, true);
    assert.equal(bodyEnabled.vapidPublicKey, cfg.vapidPublicKey);
    assert.deepEqual(bodyEnabled.corridors, ["yamuna-expressway", "agra-lucknow", "nh-44"]);
  });

  it("blocks subscription mutations when feature flag is disabled and has no broadcast route", async () => {
    const store = new InMemoryDynamoStore();
    const disabledCfg = loadConfig({ NOTIFICATIONS_ENABLED: "false" });

    const postDisabled = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "POST" } },
        rawPath: "/notifications/subscriptions",
        body: JSON.stringify(makeSubRequest()),
      },
      null,
      { config: disabledCfg, ddbClient: store }
    );
    assert.equal(postDisabled.statusCode, 503);

    const broadcast = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "POST" } },
        rawPath: "/notifications/broadcast",
        body: JSON.stringify({ message: "hi" }),
      },
      null,
      { config: enabledConfig(), ddbClient: store }
    );
    assert.equal(broadcast.statusCode, 404);
  });

  it("creates, authenticates, reads, updates/renews, and deletes subscriptions safely", async () => {
    const store = new InMemoryDynamoStore();
    const cfg = enabledConfig();
    const nowMs = 1_766_025_600_000;
    const reqBody = makeSubRequest({ language: "hi-IN" });

    // Create (201)
    const createResp = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "POST" } },
        rawPath: "/notifications/subscriptions",
        body: JSON.stringify(reqBody),
      },
      null,
      { config: cfg, ddbClient: store, nowMs }
    );
    assert.equal(createResp.statusCode, 201);
    const created = JSON.parse(createResp.body);
    assert.ok(created.subscriptionId);
    assert.ok(created.managementToken);
    assert.equal(created.language, "hi-IN");
    assert.equal(created.endpoint, undefined);
    assert.equal(created.p256dh, undefined);
    assert.equal(created.auth, undefined);

    // Duplicate registration without token -> 409 takeover blocked
    const dupNoAuth = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "POST" } },
        rawPath: "/notifications/subscriptions",
        body: JSON.stringify(reqBody),
      },
      null,
      { config: cfg, ddbClient: store, nowMs: nowMs + 1000 }
    );
    assert.equal(dupNoAuth.statusCode, 409);

    // Missing token -> 401; wrong token -> 403
    const getNoAuth = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "GET" } },
        rawPath: `/notifications/subscriptions/${created.subscriptionId}`,
        pathParameters: { subscriptionId: created.subscriptionId },
      },
      null,
      { config: cfg, ddbClient: store, nowMs }
    );
    assert.equal(getNoAuth.statusCode, 401);

    const getWrongAuth = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "GET" } },
        rawPath: `/notifications/subscriptions/${created.subscriptionId}`,
        pathParameters: { subscriptionId: created.subscriptionId },
        headers: { "X-Subscription-Token": "wrong-token" },
      },
      null,
      { config: cfg, ddbClient: store, nowMs }
    );
    assert.equal(getWrongAuth.statusCode, 403);

    // Valid GET never returns token, endpoint, or keys
    const getOk = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "GET" } },
        rawPath: `/notifications/subscriptions/${created.subscriptionId}`,
        pathParameters: { subscriptionId: created.subscriptionId },
        headers: { "X-Subscription-Token": created.managementToken },
      },
      null,
      { config: cfg, ddbClient: store, nowMs }
    );
    assert.equal(getOk.statusCode, 200);
    const meta = JSON.parse(getOk.body);
    assert.equal(meta.managementToken, undefined);
    assert.equal(meta.endpoint, undefined);

    // Valid PATCH renews 7-day TTL and updates preferences
    const patchOk = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "PATCH" } },
        rawPath: `/notifications/subscriptions/${created.subscriptionId}`,
        pathParameters: { subscriptionId: created.subscriptionId },
        headers: { Authorization: `Bearer ${created.managementToken}` },
        body: JSON.stringify({
          corridorId: "nh-44",
          minSeverity: "PILEUP_RISK",
          renew: true,
        }),
      },
      null,
      { config: cfg, ddbClient: store, nowMs: nowMs + 60_000 }
    );
    assert.equal(patchOk.statusCode, 200);
    const patched = JSON.parse(patchOk.body);
    assert.equal(patched.corridorId, "nh-44");
    assert.equal(patched.minSeverity, "PILEUP_RISK");
    assert.equal(patched.revision, 2);
    assert.ok(patched.expiresAtMs > created.expiresAtMs);

    // Valid DELETE then second DELETE -> 404
    const delOk = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "DELETE" } },
        rawPath: `/notifications/subscriptions/${created.subscriptionId}`,
        pathParameters: { subscriptionId: created.subscriptionId },
        headers: { "X-Subscription-Token": created.managementToken },
      },
      null,
      { config: cfg, ddbClient: store, nowMs: nowMs + 65_000 }
    );
    assert.equal(delOk.statusCode, 200);

    const delAgain = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "DELETE" } },
        rawPath: `/notifications/subscriptions/${created.subscriptionId}`,
        pathParameters: { subscriptionId: created.subscriptionId },
        headers: { "X-Subscription-Token": created.managementToken },
      },
      null,
      { config: cfg, ddbClient: store, nowMs: nowMs + 66_000 }
    );
    assert.equal(delAgain.statusCode, 404);
  });

  it("allows clean replacement only after subscription expiry and handles concurrent creates", async () => {
    const store = new InMemoryDynamoStore();
    const cfg = enabledConfig();
    const nowMs = 1_766_025_600_000;
    const reqBody = makeSubRequest();

    const [r1, r2] = await Promise.all([
      handleSubscriptionEvent(
        {
          requestContext: { http: { method: "POST" } },
          rawPath: "/notifications/subscriptions",
          body: JSON.stringify(reqBody),
        },
        null,
        { config: cfg, ddbClient: store, nowMs }
      ),
      handleSubscriptionEvent(
        {
          requestContext: { http: { method: "POST" } },
          rawPath: "/notifications/subscriptions",
          body: JSON.stringify(reqBody),
        },
        null,
        { config: cfg, ddbClient: store, nowMs }
      ),
    ]);
    const codes = [r1.statusCode, r2.statusCode].sort();
    assert.deepEqual(codes, [201, 409]);

    // After 8 days (expired), new registration cleanly replaces expired item with new token
    const laterMs = nowMs + 8 * 24 * 60 * 60 * 1000;
    const replaceResp = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "POST" } },
        rawPath: "/notifications/subscriptions",
        body: JSON.stringify(reqBody),
      },
      null,
      { config: cfg, ddbClient: store, nowMs: laterMs }
    );
    assert.equal(replaceResp.statusCode, 201);
  });

  it("rejects SSRF URLs, private DNS resolution, invalid keys, oversized bodies, and extra fields", async () => {
    const store = new InMemoryDynamoStore();
    const cfg = enabledConfig();

    const invalidCases = [
      { body: "x".repeat(9000) },
      { body: JSON.stringify({ ...makeSubRequest(), unexpected: true }) },
      { body: JSON.stringify(makeSubRequest({ corridorId: "bad-corridor" })) },
      { body: JSON.stringify(makeSubRequest({ language: "fr-FR" })) },
      { body: JSON.stringify(makeSubRequest({ minSeverity: "CLEAR" })) },
      { body: JSON.stringify(makeSubRequest({ endpoint: "http://fcm.googleapis.com/fcm/send/a" })) },
      { body: JSON.stringify(makeSubRequest({ endpoint: "https://169.254.169.254/latest/meta-data" })) },
      { body: JSON.stringify(makeSubRequest({ endpoint: "https://localhost:8000/push" })) },
      { body: JSON.stringify(makeSubRequest({ endpoint: "https://fcm.googleapis.com.evil.com/send" })) },
      { body: JSON.stringify(makeSubRequest({ endpoint: "https://user:pass@fcm.googleapis.com/fcm/send/x" })) },
      { body: JSON.stringify(makeSubRequest({ endpoint: "https://fcm.googleapis.com:8443/fcm/send/x" })) },
      {
        body: JSON.stringify(
          makeSubRequest({ keys: { p256dh: "dG9vLXNob3J0", auth: "dG9vLXNob3J0" } })
        ),
      },
    ];

    for (const c of invalidCases) {
      const resp = await handleSubscriptionEvent(
        {
          requestContext: { http: { method: "POST" } },
          rawPath: "/notifications/subscriptions",
          body: c.body,
        },
        null,
        { config: cfg, ddbClient: store }
      );
      assert.equal(resp.statusCode, 400);
    }

    await assert.rejects(
      () =>
        verifyEndpointDnsPublic(
          "https://fcm.googleapis.com/fcm/send/abc",
          async () => [{ address: "127.0.0.1", family: 4 }]
        ),
      /disallowed IP/
    );
    await assert.rejects(
      () =>
        verifyEndpointDnsPublic(
          "https://fcm.googleapis.com/fcm/send/abc",
          async () => [{ address: "169.254.169.254", family: 4 }]
        ),
      /disallowed IP/
    );
  });

  it("sanitizes internal 500 errors cleanly", async () => {
    const cfg = enabledConfig();
    const brokenDdb = {
      send: async () => {
        throw new Error("arn:aws:dynamodb:secret-internal-failure");
      },
    };
    const resp = await handleSubscriptionEvent(
      {
        requestContext: { http: { method: "POST" } },
        rawPath: "/notifications/subscriptions",
        body: JSON.stringify(makeSubRequest()),
      },
      null,
      { config: cfg, ddbClient: brokenDdb }
    );
    assert.equal(resp.statusCode, 500);
    assert.equal(resp.body.includes("secret-internal-failure"), false);
    assert.deepEqual(JSON.parse(resp.body), { error: "Internal server error" });
  });
});
