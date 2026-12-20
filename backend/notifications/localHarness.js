"use strict";

const http = require("node:http");

const { loadConfig } = require("./config");
const { clearCredentialCache } = require("./credentialProvider");
const { dispatchHazardNotifications } = require("./dispatcherHandler");
const { InMemoryDynamoStore } = require("./mockDynamoStore");
const { handleSubscriptionEvent } = require("./subscriptionHandler");
const { createMockWebPushTransport } = require("./webPushTransport");

function createOfflineNotificationHarness(options = {}) {
  clearCredentialCache();
  const store = options.store || new InMemoryDynamoStore();
  const config =
    options.config ||
    loadConfig({
      NOTIFICATIONS_ENABLED: "true",
      MOCK_WEBPUSH: "true",
      VAPID_SUBJECT: "mailto:impact-titans@example.com",
      ALLOWED_CORS_ORIGIN: "http://localhost:5173",
      ...(options.envOverrides || {}),
    });
  const transport =
    options.transport || createMockWebPushTransport(options.mockBehavior || {});

  function seedAuthoritativeSegment({
    corridorId,
    geohash,
    state,
    transitionVersion = 1,
    resetGeneration = 0,
    eventId,
    resetInProgress = false,
    trustedOrigin = true,
  }) {
    const segTable = store.getTableMap(config.segmentTableName);
    segTable.set(`CORRIDOR#${corridorId}:::META#LIFECYCLE`, {
      PK: `CORRIDOR#${corridorId}`,
      SK: "META#LIFECYCLE",
      corridorId,
      resetGeneration,
      resetInProgress,
    });
    segTable.set(`CORRIDOR#${corridorId}:::GH#${geohash}`, {
      PK: `CORRIDOR#${corridorId}`,
      SK: `GH#${geohash}`,
      corridorId,
      geohash,
      state,
      transitionVersion,
      resetGeneration,
      lastEventId: eventId,
      trustedOrigin,
    });
  }

  function listSanitizedDeliveryRecords() {
    const map = store.getTableMap(config.deliveryRecordsTableName);
    return Array.from(map.values()).map((rec) => ({
      PK: rec.PK,
      SK: rec.SK,
      deliveryStatus: rec.deliveryStatus || null,
      attemptCount: rec.attemptCount || null,
      lastStatusCode: rec.lastStatusCode || null,
      lastErrorCode: rec.lastErrorCode || null,
      lastEventId: rec.lastEventId || null,
      lastResetGeneration: rec.lastResetGeneration ?? null,
    }));
  }

  return {
    store,
    config,
    transport,
    seedAuthoritativeSegment,
    listSanitizedDeliveryRecords,
    handleApi: (event, deps = {}) =>
      handleSubscriptionEvent(event, null, {
        config,
        ddbClient: store,
        ...deps,
      }),
    dispatch: (hazardEvent, context = null, deps = {}) =>
      dispatchHazardNotifications(hazardEvent, context, {
        config,
        ddbClient: store,
        transport,
        ...deps,
      }),
  };
}

function startLoopbackServer(port = 8001) {
  const harness = createOfflineNotificationHarness();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const pathParts = url.pathname.split("/").filter(Boolean);
      const pathParameters = {};
      if (
        pathParts[0] === "notifications" &&
        pathParts[1] === "subscriptions" &&
        pathParts[2]
      ) {
        pathParameters.subscriptionId = pathParts[2];
      }

      const lambdaResp = await harness.handleApi({
        requestContext: { http: { method: req.method } },
        rawPath: url.pathname,
        pathParameters,
        headers: req.headers,
        body: bodyStr || null,
      });

      res.writeHead(lambdaResp.statusCode, lambdaResp.headers);
      res.end(lambdaResp.body);
    });
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(
      `ZeroVis Offline Notification Harness listening on http://127.0.0.1:${port}`
    );
  });
  return { server, harness };
}

if (require.main === module) {
  const port = Number(process.env.NOTIFICATION_HARNESS_PORT || 8001);
  startLoopbackServer(port);
}

module.exports = {
  createOfflineNotificationHarness,
  startLoopbackServer,
};
