import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const NOTIF_DIR = path.join(REPO_ROOT, "backend", "notifications");
const webPush = require(path.join(NOTIF_DIR, "node_modules", "web-push"));
const { createOfflineNotificationHarness } = require(path.join(
  NOTIF_DIR,
  "localHarness.js"
));
const { buildNotificationPayload } = require(path.join(
  NOTIF_DIR,
  "notificationTemplates.js"
));

export function startNotificationLoopback({ enabled = true } = {}) {
  const keys = webPush.generateVAPIDKeys();
  const harness = createOfflineNotificationHarness({
    envOverrides: {
      NOTIFICATIONS_ENABLED: enabled ? "true" : "false",
      MOCK_WEBPUSH: "true",
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_SUBJECT: "mailto:impact-titans@example.com",
      ALLOWED_CORS_ORIGIN: "http://127.0.0.1:14273",
      ALLOW_LOCALHOST_CORS: "true",
    },
  });

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const bodyStr = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const parts = url.pathname.split("/").filter(Boolean);
      const pathParameters = {};
      if (parts[0] === "notifications" && parts[1] === "subscriptions" && parts[2]) {
        pathParameters.subscriptionId = parts[2];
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

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        harness,
        vapidKeys: keys,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

export async function startFastApiLoopback() {
  const pyExe = path.join(REPO_ROOT, ".venv", "Scripts", "python.exe");
  if (!fs.existsSync(pyExe)) {
    throw new Error("Missing .venv python.exe for FastAPI loopback server");
  }
  const port = 18050 + Math.floor(Math.random() * 200);
  const proc = spawn(
    pyExe,
    [
      "-m",
      "uvicorn",
      "backend.local_dev.server:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        MOCK_POLLY: "true",
        NOTIFICATIONS_ENABLED: "true",
        RESET_AUTH_TOKEN: "e2e-reset-secret",
        TELEMETRY_INGEST_TOKEN: "e2e-ingest-secret",
        ALLOWED_CORS_ORIGIN: "http://127.0.0.1:14273",
      },
      stdio: "ignore",
    }
  );

  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(`${baseUrl}/health`);
      if (r.ok) {
        return {
          baseUrl,
          close: () => {
            try {
              proc.kill();
            } catch {
              // ignore
            }
          },
        };
      }
    } catch {
      // Wait for startup
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  try {
    proc.kill();
  } catch {
    // ignore
  }
  throw new Error("FastAPI loopback server failed to become healthy");
}

export async function attachBackendRoutes(page, { notifBaseUrl, apiBaseUrl = null }) {
  const handle = async (route) => {
    const reqUrl = new URL(route.request().url());
    const isNotif = reqUrl.pathname.startsWith("/notifications");
    const targetBase = isNotif ? notifBaseUrl : apiBaseUrl;
    if (!targetBase) {
      await route.abort("connectionrefused");
      return;
    }
    try {
      const headers = { ...route.request().headers() };
      delete headers.host;
      delete headers["content-length"];
      const resp = await fetch(`${targetBase}${reqUrl.pathname}${reqUrl.search}`, {
        method: route.request().method(),
        headers,
        body: ["GET", "HEAD"].includes(route.request().method())
          ? undefined
          : route.request().postData() ?? undefined,
      });
      const text = await resp.text();
      const respHeaders = {};
      resp.headers.forEach((v, k) => {
        respHeaders[k] = v;
      });
      await route.fulfill({
        status: resp.status,
        headers: respHeaders,
        body: text,
      });
    } catch {
      await route.abort("failed");
    }
  };
  await page.route("http://127.0.0.1:8000/**", handle);
  await page.route("http://localhost:8000/**", handle);
}

export { buildNotificationPayload, webPush };
