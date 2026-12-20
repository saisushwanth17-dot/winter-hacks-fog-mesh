"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it } = require("node:test");
const vm = require("node:vm");

const { loadConfig } = require("../config");
const { dispatchHazardNotifications } = require("../dispatcherHandler");
const { InMemoryDynamoStore } = require("../mockDynamoStore");
const { handleSubscriptionEvent } = require("../subscriptionHandler");
const { createMockWebPushTransport } = require("../webPushTransport");

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const PYTHON_EXE = path.join(REPO_ROOT, ".venv", "Scripts", "python.exe");
const SW_PATH = path.join(REPO_ROOT, "frontend", "public", "sw.js");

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

function loadRealServiceWorker() {
  const code = fs.readFileSync(SW_PATH, "utf8");
  const stores = {
    history: new Map(),
    segmentOrder: new Map(),
    seenEvents: new Map(),
  };
  const shown = [];
  const makeReq = (fn) => {
    const req = { result: null, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      fn(req);
      if (req.onsuccess) req.onsuccess({ target: req });
    });
    return req;
  };
  const indexedDB = {
    open: () =>
      makeReq((r) => {
        r.result = {
          close: () => {},
          objectStoreNames: { contains: () => true },
          createObjectStore: () => {},
          transaction: () => {
            const tx = { _oncomplete: null, onerror: null, abort: () => {} };
            return {
              ...tx,
              set oncomplete(fn) {
                tx._oncomplete = fn;
                setTimeout(() => fn && fn(), 0);
              },
              get oncomplete() {
                return tx._oncomplete;
              },
              objectStore: (name) => ({
                get: (k) => makeReq((rq) => { rq.result = stores[name].get(k) || null; }),
                getAll: () => makeReq((rq) => { rq.result = Array.from(stores[name].values()); }),
                put: (v) => {
                  const kp = name === "segmentOrder" ? v.segmentKey : v.eventId;
                  stores[name].set(kp, v);
                  return makeReq((rq) => { rq.result = kp; });
                },
                delete: (k) => {
                  stores[name].delete(k);
                  return makeReq((rq) => { rq.result = undefined; });
                },
              }),
            };
          },
        };
      }),
  };
  const selfMock = {
    location: { origin: "https://zerovis.example.com" },
    registration: {
      showNotification: async (title, opts) => {
        shown.push({ title, opts });
      },
    },
    clients: { matchAll: async () => [] },
    addEventListener: () => {},
  };
  const ctx = vm.createContext({
    self: selfMock,
    indexedDB,
    URL,
    Date,
    Set,
    Map,
    Promise,
    JSON,
    Number,
    String,
    Array,
    Math,
    encodeURIComponent,
    globalThis: {},
  });
  vm.runInContext(code, ctx);
  return { internals: ctx.globalThis.__ZEROVIS_SW_INTERNALS__, stores, shown };
}

describe("Stage N4 True Cross-Stack End-to-End Integration (Python Consensus -> Dispatcher -> Service Worker)", () => {
  it("drives real Python telemetry_handler + trusted_simulator -> local SFN contract -> Node dispatcher -> real sw.js for en-IN & hi-IN", async (t) => {
    if (!fs.existsSync(PYTHON_EXE)) {
      t.skip(".venv python.exe unavailable");
      return;
    }

    // 1. Run REAL Python telemetry_handler + trusted_simulator in child Python process (stateful DDB & SFN capture)
    const pyScript = `
import json, os, sys, time
from types import ModuleType
from unittest.mock import MagicMock, patch
sys.path.insert(0, r"${REPO_ROOT.replace(/\\/g, "\\\\")}")

from backend.consensus import handler as h
from backend.local_dev.trusted_simulator import build_scenario_pings

fake_cond = ModuleType("boto3.dynamodb.conditions")
class Key:
    def __init__(self, n): self.name = n
    def eq(self, v): return (self.name, v)
fake_cond.Key = Key
fake_ddb = ModuleType("boto3.dynamodb"); fake_ddb.conditions = fake_cond
fake_boto = ModuleType("boto3"); fake_boto.dynamodb = fake_ddb
sys.modules["boto3"] = fake_boto
sys.modules["boto3.dynamodb"] = fake_ddb
sys.modules["boto3.dynamodb.conditions"] = fake_cond

os.environ["STATE_MACHINE_ARN"] = "arn:aws:states:ap-south-1:123456789012:stateMachine:FogEscalation"
os.environ["NOTIFICATIONS_ENABLED"] = "true"
os.environ["TELEMETRY_INGEST_TOKEN"] = "e2e-ingest-secret"

tel_items = {}
seg_items = {}
sfn_inputs = []

class TelTable:
    name = "FogTelemetryEvents"
    def put_item(self, Item): tel_items[(Item["PK"], Item["SK"])] = dict(Item)
    def query(self, **kw):
        pk = kw["KeyConditionExpression"][1]
        return {"Items": [dict(v) for k, v in tel_items.items() if k[0] == pk]}

class SegTable:
    name = "CorridorSegmentState"
    def get_item(self, Key):
        it = seg_items.get((Key["PK"], Key["SK"]))
        return {"Item": dict(it)} if it else {}
    def put_item(self, **kw):
        it = kw["Item"]
        seg_items[(it["PK"], it["SK"])] = dict(it)
    def update_item(self, **kw): pass

ddb = MagicMock()
ddb.meta = None
ddb.Table.side_effect = lambda n: TelTable() if "Telemetry" in n else SegTable()
sfn = MagicMock()
def start_exec(**kw):
    sfn_inputs.append(json.loads(kw["input"]))
    return {"executionArn": "arn:aws:states:ap-south-1:123456789012:execution:FogEscalation:" + kw["name"]}
sfn.start_execution.side_effect = start_exec

now_ms = int(time.time() * 1000)
with patch.object(h, "_get_dynamodb", return_value=ddb), patch.object(h, "_get_sfn_client", return_value=sfn):
    # Public pings first -> cannot enable notifications or suppress trusted transition
    for ping in build_scenario_pings("patchy", corridor_id="yamuna-expressway", base_ts_ms=now_ms):
        ping["vehicleId"] = "PUB-" + ping["vehicleId"]
        h.telemetry_handler({"requestContext": {"http": {"method": "POST"}}, "body": json.dumps(ping)}, None)
    # Trusted simulator pileup scenario
    for ping in build_scenario_pings("pileup", corridor_id="yamuna-expressway", base_ts_ms=now_ms + 500):
        h.telemetry_handler({"requestContext": {"http": {"method": "POST"}}, "headers": {"X-Telemetry-Ingest-Token": "e2e-ingest-secret"}, "body": json.dumps(ping)}, None)

out = {
    "sfn_inputs": sfn_inputs,
    "segment": json.loads(json.dumps(list(seg_items.values()), default=lambda x: float(x) if hasattr(x, "as_tuple") else str(x)))
}
print(json.dumps(out))
`;

    const rawOut = execFileSync(PYTHON_EXE, ["-c", pyScript], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const pyResult = JSON.parse(rawOut);
    assert.ok(pyResult.sfn_inputs.length >= 2);
    const trustedEvents = pyResult.sfn_inputs.filter(
      (ev) => ev.telemetryTrustTier === "TRUSTED_SIMULATOR" && ev.notificationEligible === true
    );
    assert.equal(trustedEvents.length, 2, "Expected PATCHY_FOG then PILEUP_RISK trusted SFN inputs");
    const pileupEvt = trustedEvents[trustedEvents.length - 1];
    assert.equal(pileupEvt.newState, "PILEUP_RISK");

    // 2. Seed Node store with authoritative segment emitted by Python + English & Hindi subscriptions (plus other corridor)
    const store = new InMemoryDynamoStore();
    const config = loadConfig({
      NOTIFICATIONS_ENABLED: "true",
      MOCK_WEBPUSH: "true",
      VAPID_SUBJECT: "mailto:impact-titans@example.com",
    });
    const segRecord = pyResult.segment.find((s) => s.SK && s.SK.startsWith("GH#"));
    assert.ok(segRecord);
    store.getTableMap(config.segmentTableName).set(`${segRecord.PK}:::META#LIFECYCLE`, {
      PK: segRecord.PK,
      SK: "META#LIFECYCLE",
      corridorId: "yamuna-expressway",
      resetGeneration: 0,
      resetInProgress: false,
    });
    store.getTableMap(config.segmentTableName).set(`${segRecord.PK}:::${segRecord.SK}`, segRecord);

    const createSub = async (corridorId, language) => {
      const r = await handleSubscriptionEvent(
        {
          requestContext: { http: { method: "POST" } },
          rawPath: "/notifications/subscriptions",
          body: JSON.stringify({
            corridorId,
            language,
            minSeverity: "PATCHY_FOG",
            subscription: {
              endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomBytes(6).toString("hex")}`,
              keys: makeKeys(),
            },
          }),
        },
        null,
        { config, ddbClient: store, nowMs: pileupEvt.occurredAtMs }
      );
      assert.equal(r.statusCode, 201);
      return JSON.parse(r.body);
    };

    const enSub = await createSub("yamuna-expressway", "en-IN");
    const hiSub = await createSub("yamuna-expressway", "hi-IN");
    const otherSub = await createSub("nh-44", "en-IN");

    // 3. Emulate SFN CheckNotificationEligibility Choice gate on the trusted event -> Node Dispatcher
    assert.equal(pileupEvt.simulation, true);
    assert.equal(pileupEvt.notificationEligible, true);
    assert.equal(pileupEvt.telemetryTrustTier, "TRUSTED_SIMULATOR");

    const capturedPayloads = [];
    const innerTransport = createMockWebPushTransport();
    const capturingTransport = {
      async sendNotification(sub, serializedPayload, opts) {
        capturedPayloads.push({ subscriptionId: opts.subscriptionId, serializedPayload, opts });
        return innerTransport.sendNotification(sub, serializedPayload, opts);
      },
    };

    const dispRes = await dispatchHazardNotifications(pileupEvt, null, {
      config,
      ddbClient: store,
      transport: capturingTransport,
      nowFn: () => pileupEvt.occurredAtMs + 1500,
    });

    assert.equal(dispRes.status, "COMPLETED");
    assert.equal(dispRes.metrics.sent, 2);
    assert.equal(capturedPayloads.length, 2);
    assert.equal(
      capturedPayloads.some((p) => p.subscriptionId === otherSub.subscriptionId),
      false,
      "nh-44 subscriber must not receive yamuna-expressway event"
    );

    // 4. Feed EXACT serialized payloads emitted by Node dispatcher into REAL public/sw.js instances!
    for (const langSub of [enSub, hiSub]) {
      const delivered = capturedPayloads.find(
        (p) => p.subscriptionId === langSub.subscriptionId
      );
      assert.ok(delivered);
      const sw = loadRealServiceWorker();
      const swOut = await sw.internals.processPushPayload(
        delivered.serializedPayload,
        pileupEvt.occurredAtMs + 2500
      );
      assert.equal(swOut.status, "DISPLAYED");
      assert.equal(sw.shown.length, 1);
      assert.equal(sw.stores.history.size, 1);
      const savedHist = sw.stores.history.get(pileupEvt.eventId);
      assert.equal(savedHist.language, langSub.language);
      assert.equal(savedHist.corridorId, "yamuna-expressway");
      assert.equal(savedHist.transitionVersion, pileupEvt.transitionVersion);
      if (langSub.language === "hi-IN") {
        assert.match(sw.shown[0].title, /सिमुलेशन अलर्ट/);
      } else {
        assert.match(sw.shown[0].title, /ZeroVis Simulation Alert/);
      }
    }
  });
});
