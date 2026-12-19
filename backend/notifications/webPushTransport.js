"use strict";

const dns = require("node:dns");
const https = require("node:https");
const webPush = require("web-push");

const {
  isPrivateOrDisallowedIp,
  verifyEndpointDnsPublic,
} = require("./endpointValidation");

function createSsrfSafeHttpsAgent(customLookup = dns.lookup) {
  return new https.Agent({
    keepAlive: false,
    lookup(hostname, options, callback) {
      const cb = typeof options === "function" ? options : callback;
      const opts = typeof options === "object" && options !== null ? options : {};
      customLookup(hostname, opts, (err, address, family) => {
        if (err) {
          cb(err);
          return;
        }
        const entries = Array.isArray(address)
          ? address
          : [{ address, family }];
        for (const entry of entries) {
          if (isPrivateOrDisallowedIp(entry.address)) {
            cb(new Error("SSRF protection blocked private/disallowed resolved IP"));
            return;
          }
        }
        if (Array.isArray(address)) {
          cb(null, address);
        } else {
          cb(null, address, family);
        }
      });
    },
  });
}

function createMockWebPushTransport(behavior = {}) {
  const deliveries = [];
  const state = {
    defaultBehavior: behavior.defaultBehavior || { statusCode: 201 },
    perEndpoint: behavior.perEndpoint || {},
    callCount: 0,
  };

  async function sendNotification(subscription, serializedPayload, options) {
    state.callCount += 1;
    deliveries.push({
      subscriptionId: options.subscriptionId || null,
      language: options.language || null,
      ttl: options.TTL,
      urgency: options.urgency,
      byteLength: Buffer.byteLength(serializedPayload, "utf8"),
    });

    const override =
      (options.subscriptionId && state.perEndpoint[options.subscriptionId]) ||
      state.perEndpoint[subscription.endpoint] ||
      state.defaultBehavior;

    const rule = typeof override === "function" ? await override(state.callCount) : override;

    if (rule && rule.error) {
      throw rule.error;
    }

    const statusCode = Number((rule && rule.statusCode) || 201);
    if (statusCode >= 200 && statusCode < 300) {
      return { statusCode, headers: (rule && rule.headers) || {} };
    }

    const pushErr = new Error(`Mock WebPush HTTP ${statusCode}`);
    pushErr.statusCode = statusCode;
    pushErr.headers = (rule && rule.headers) || {};
    throw pushErr;
  }

  return {
    isMock: true,
    deliveries,
    state,
    sendNotification,
  };
}

function createRealWebPushTransport(config, options = {}) {
  const lookupFn = options.dnsLookup;
  const pushClient = options.webPushClient || webPush;

  async function sendNotification(subscription, serializedPayload, sendOpts) {
    if (
      config.mockWebPush ||
      process.env.NODE_ENV === "test" ||
      Boolean(process.env.NODE_TEST_CONTEXT)
    ) {
      throw new Error(
        "Real outbound Web Push blocked in mock/test mode."
      );
    }

    // Re-validate endpoint host and resolved DNS IPs right before sending (anti-SSRF / no DNS rebinding)
    await verifyEndpointDnsPublic(subscription.endpoint, lookupFn);

    const requestOptions = {
      vapidDetails: {
        subject: sendOpts.vapidDetails.subject,
        publicKey: sendOpts.vapidDetails.publicKey,
        privateKey: sendOpts.vapidDetails.privateKey,
      },
      TTL: sendOpts.TTL,
      urgency: sendOpts.urgency || "high",
      timeout: config.webPushTimeoutMs,
      agent: createSsrfSafeHttpsAgent(),
    };

    const resp = await pushClient.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.keys.p256dh,
          auth: subscription.keys.auth,
        },
      },
      serializedPayload,
      requestOptions
    );

    return {
      statusCode: resp && resp.statusCode ? resp.statusCode : 201,
      headers: (resp && resp.headers) || {},
    };
  }

  return {
    isMock: false,
    sendNotification,
  };
}

function selectWebPushTransport(config, options = {}) {
  if (options.transport) {
    return options.transport;
  }
  if (config.mockWebPush) {
    return createMockWebPushTransport(options.mockBehavior);
  }
  return createRealWebPushTransport(config, options);
}

module.exports = {
  createSsrfSafeHttpsAgent,
  createMockWebPushTransport,
  createRealWebPushTransport,
  selectWebPushTransport,
};
