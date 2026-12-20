/**
 * ZeroVis Stage N2B Notification API Client
 * Integrates GET /notifications/config and /notifications/subscriptions* with X-Subscription-Token.
 */

const rawBase =
  import.meta.env?.VITE_NOTIFICATION_API_BASE_URL ||
  import.meta.env?.VITE_API_BASE_URL ||
  "http://localhost:8000";

export const NOTIFICATION_API_BASE_URL = String(rawBase).replace(/\/+$/, "");

async function requestNotificationJson(
  path,
  options = {},
  timeoutMs = 6000,
  baseUrl = NOTIFICATION_API_BASE_URL,
  fetchFn = typeof fetch !== "undefined" ? fetch : null
) {
  if (!fetchFn) {
    throw new Error("Fetch API unavailable");
  }
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetchFn(`${baseUrl}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });

    const text = await resp.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }

    if (!resp.ok) {
      const msg =
        (data && typeof data.error === "string" && data.error) ||
        (data && typeof data.detail === "string" && data.detail) ||
        `HTTP ${resp.status}`;
      const error = new Error(msg);
      error.status = resp.status;
      error.code = data && data.code ? data.code : null;
      throw error;
    }

    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid notification server response.");
    }
    return data;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

export function getNotificationConfig(opts = {}) {
  return requestNotificationJson(
    "/notifications/config",
    { method: "GET" },
    5000,
    opts.baseUrl,
    opts.fetchFn
  );
}

export function createSubscription(payload, opts = {}) {
  const headers = opts.managementToken
    ? { "X-Subscription-Token": opts.managementToken }
    : {};
  return requestNotificationJson(
    "/notifications/subscriptions",
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    },
    6000,
    opts.baseUrl,
    opts.fetchFn
  );
}

export function getSubscription(subscriptionId, managementToken, opts = {}) {
  return requestNotificationJson(
    `/notifications/subscriptions/${encodeURIComponent(subscriptionId)}`,
    {
      method: "GET",
      headers: { "X-Subscription-Token": managementToken },
    },
    5000,
    opts.baseUrl,
    opts.fetchFn
  );
}

export function updateSubscription(
  subscriptionId,
  managementToken,
  updates,
  opts = {}
) {
  return requestNotificationJson(
    `/notifications/subscriptions/${encodeURIComponent(subscriptionId)}`,
    {
      method: "PATCH",
      headers: { "X-Subscription-Token": managementToken },
      body: JSON.stringify(updates),
    },
    6000,
    opts.baseUrl,
    opts.fetchFn
  );
}

export function deleteSubscription(subscriptionId, managementToken, opts = {}) {
  return requestNotificationJson(
    `/notifications/subscriptions/${encodeURIComponent(subscriptionId)}`,
    {
      method: "DELETE",
      headers: { "X-Subscription-Token": managementToken },
    },
    5000,
    opts.baseUrl,
    opts.fetchFn
  );
}
