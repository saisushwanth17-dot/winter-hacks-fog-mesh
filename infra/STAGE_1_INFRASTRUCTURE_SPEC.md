# ZeroVis — Stage 1 Infrastructure Specification (`infra/`)

**Project:** ZeroVis (Winter Hacks 2026 — Impact Titans, Team Code: `4FA66F`)  
**Role:** Member 1 — AWS Infrastructure, Deployment & Step Functions Owner  
**Branch:** `feat/infra-aws` | **Owned Directory:** `infra/` | **Status:** Stage 1 Specification (Pre-Implementation, Offline Only)

> **Scope Note:** ZeroVis is a simulated hackathon prototype for expressway black-fog hazard detection and voice alerting, not a validated real-world driving safety system. All items marked **Pending Team Confirmation** or **Proposed** must be confirmed before Stage 2/3 implementation and deployment.

---

## 1. Confirmed Project Configuration

| Setting | Confirmed Value | Source |
|---|---|---|
| Project Name | `ZeroVis` | User Stage 1 directive |
| SAM Stack Name | `zerovis` | User Stage 1 directive |
| AWS Amplify App Name | `zerovis` | User Stage 1 directive |
| AWS Region | `ap-south-1` (Mumbai) | Master Build Blueprint & Stage 1 |
| Target Lambda Runtime | `python3.11` | User Stage 1 directive & Member 3 confirmation |
| SAM Template Path | `infra/template.yaml` | Master Build Blueprint & Stage 1 |
| Step Functions ASL Path | `infra/statemachine/fog_escalation.asl.json` | Master Build Blueprint & Stage 1 |
| Step Functions Type | `STANDARD` | Master Build Blueprint & Stage 1 |
| Required SAM Outputs | `ApiBaseUrl`, `StateMachineArn` | Master Build Blueprint & Stage 1 |
| Local Emulation Restrictions | No Docker, No LocalStack | Master Build Blueprint & Stage 1 |
| Auth Scope | Intentionally no Amazon Cognito | Master Build Blueprint |

---

## 2. Architecture Diagram

```text
+-------------------------------------------------------------------------+
|  Browser (Driver Audio HUD + Expressway Simulator)                      |
|  Hosted on AWS Amplify App: "zerovis" (frontend/ React + Vite SPA)      |
|  Env var: VITE_API_BASE_URL = <SAM Output: ApiBaseUrl>                  |
+----+-------------------------------+-------------------------------+----+
     | POST /telemetry               | GET /corridor/{id}/state      | POST /voice/alert
     | POST /corridor/{id}/reset     |                               |
     v                               v                               v
+-------------------------------------------------------------------------+
|  Amazon API Gateway — HTTP API v2 (ZeroVisHttpApi)                      |
|  - CORS (localhost:5173 + Amplify origin)                               |
|  - Stage rate/burst throttling (abuse protection)                       |
+----+-----------------------+-----------------------+---------------+----+
     |                       |                       |               |
     v                       v                       v               v
+-------------+       +-------------+         +-------------+ +---------------+
| Telemetry   |       | Corridor    |         | Corridor    | | Voice Alert   |
| Lambda      |       | State       |         | Reset       | | Lambda        |
| (M2 Pending)|       | Lambda      |         | Lambda      | | (M3 Verified) |
|             |       | (M2 Pending)|         | (M2 Pending)| | handler.      |
|             |       |             |         |             | | lambda_handler|
+--+-------+--+       +------+------+         +------+------+ +-------+-------+
   |       |                 |                       |                |
   |       | PutItem / Query | Query                 | Query /        | SynthesizeSpeech
   |       | UpdateItem      |                       | BatchDelete    | (Kajal / Aditi)
   |       v                 v                       v                v
   |  +------------------------------------------------+      +---------------+
   |  | Amazon DynamoDB (PAY_PER_REQUEST, ap-south-1)  |      | Amazon Polly  |
   |  |  1. FogTelemetryEvents (TTL: expiresAt, 600s)  |      | (ap-south-1)  |
   |  |  2. CorridorSegmentState (live segment view)   |      +---------------+
   |  +-----------------------+------------------------+
   |                          ^
   | StartExecution           | Conditional Audit/Metadata Update (UpdateItem)
   | (when stateChanged=true) |
   v                          |
+-----------------------------+-------------------------------------------+
|  AWS Step Functions — Standard (FogEscalationStateMachine)              |
|  EvaluateSeverity -> TransitionTo* -> UpdateCorridorState               |
|                   -> LogEscalationMetric -> Done                        |
+------------------------------------+------------------------------------+
                                     |
                                     v
+-------------------------------------------------------------------------+
|  Amazon CloudWatch Logs & Metrics                                       |
|  - Structured JSON logs from all 4 Lambdas (retention: 7-14 days)       |
|  - Step Functions execution logs + visual state graph in AWS Console    |
+-------------------------------------------------------------------------+
```

---

## 3. Resource Inventory (`infra/template.yaml` + Supporting Services)

| Logical Resource (Proposed) | AWS Resource Type | Purpose | Status |
|---|---|---|---|
| `ZeroVisHttpApi` | `AWS::Serverless::HttpApi` | Public HTTPS API Gateway HTTP API with CORS & stage throttling | Confirmed architecture |
| `FogTelemetryEventsTable` | `AWS::DynamoDB::Table` | Per-vehicle telemetry pings, GeoHash PK, 600s TTL on `expiresAt` | Locked schema |
| `CorridorSegmentStateTable` | `AWS::DynamoDB::Table` | Live per-segment state & latest consensus snapshot | Locked schema |
| `TelemetryFunction` | `AWS::Serverless::Function` | `POST /telemetry` consensus + conditional write + SFN trigger | Pending M2 contract |
| `CorridorStateFunction` | `AWS::Serverless::Function` | `GET /corridor/{corridorId}/state` query & response assembly | Pending M2 contract |
| `CorridorResetFunction` | `AWS::Serverless::Function` | `POST /corridor/{corridorId}/reset` cleanup | Pending M2 contract |
| `VoiceAlertFunction` | `AWS::Serverless::Function` | `POST /voice/alert` Polly MP3 synthesis (`handler.lambda_handler`) | Verified M3 |
| `FogEscalationStateMachineRole` | `AWS::IAM::Role` | Least-privilege execution role for Step Functions | Proposed |
| `FogEscalationStateMachine` | `AWS::Serverless::StateMachine` (or `AWS::StepFunctions::StateMachine`) | Standard state machine from `infra/statemachine/fog_escalation.asl.json` | Confirmed workflow |
| Lambda & SFN `LogGroup`s | `AWS::Logs::LogGroup` | Explicit CloudWatch log groups with bounded retention (Cost/Hygiene) | Proposed |
| `ZeroVisAmplifyApp` | AWS Amplify Hosting (Console/CLI) | Hosts `frontend/` React+Vite SPA on HTTPS | Pending frontend & account |
| `ZeroVisBudgetAlert` | AWS Budgets (`$5` / Zero-Spend) | Cost monitoring alarm on shared deployment account | Account admin prereq |

---

## 4. Lambda Integration Matrix & Packaging Strategy

### A. Verified vs Pending Lambda Configurations

| Logical Function | API Route | CodeUri | Handler | Runtime | Verification Status |
|---|---|---|---|---|---|
| `VoiceAlertFunction` | `POST /voice/alert` | `../backend/voice/` | `handler.lambda_handler` | `python3.11` | **Verified** against `origin/feat/voice-polly` (`56e8546`) & `origin/dev` (`162bc72`) |
| `TelemetryFunction` | `POST /telemetry` | Pending M2 (proposed `../backend/` or `../backend/consensus/`) | Pending M2 | `python3.11` | **Pending** (`backend/consensus/` contains only `.gitkeep`) |
| `CorridorStateFunction` | `GET /corridor/{corridorId}/state` | Pending M2 | Pending M2 | `python3.11` | **Pending** |
| `CorridorResetFunction` | `POST /corridor/{corridorId}/reset` | Pending M2 | Pending M2 | `python3.11` | **Pending** |

### B. Member 3 Voice Lambda Verification Summary (`origin/feat/voice-polly`)

- **Handler:** `backend/voice/handler.py` -> `lambda_handler(event, context)` supports both HTTP API v2 (`requestContext.http.method`) and REST API v1 (`httpMethod`), plus base64-encoded JSON bodies.
- **Python 3.11 Compatibility:** Compatible (`from __future__ import annotations`, PEP 604 `|` union hints, standard library + `boto3`).
- **Dependencies:** `backend/voice/requirements.txt` intentionally has **no runtime packages** (relies on Lambda's built-in `boto3`).
- **Imports:** Self-contained (`polly_service`, `templates` via relative/flat fallback); **no imports from `backend/shared/`**.
- **Polly & `MOCK_POLLY`:** Calls `boto3.client("polly", region_name=os.getenv("AWS_REGION", "ap-south-1"))` with `Kajal` (`neural`) and automatic fallback to `Aditi` (`standard`); neural-safe SSML (`<speak>`, `<lang>`, `<prosody rate>`, `<break>`). `MOCK_POLLY` defaults to disabled when unset or `"false"`. Thread-safe LRU cache (`MAX_CACHE_SIZE = 256`).
- **Error Handling & Logging:** Emits single-line JSON logs to `stdout`/CloudWatch (`validation_error`, `synthesis_error`, `voice_alert_synthesized`); returns `400` on validation errors and `500` on synthesis errors without leaking internal traces.
- **CORS:** Returns `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Headers`, `Access-Control-Allow-Methods: POST,OPTIONS`, and responds `200 {"ok": true}` to `OPTIONS`.

### C. Member 2 Packaging Evaluation (Do NOT Force Member 3 to Change)

Keep Member 3's `VoiceAlertFunction` at `CodeUri: ../backend/voice/` because it is already self-contained and verified. For Member 2 (`backend/consensus/` + `backend/shared/`):

1. **Option 1 — `CodeUri: ../backend/` (Recommended if Member 2 imports `backend/shared/`):**
   - *Pros:* Zero extra CloudFormation Layer resources; `consensus` and `shared` sit together in the zip; `sam build` works reliably on Windows without Docker; avoids cross-directory import errors.
   - *Cons:* Each M2 Lambda zip also contains `backend/voice/` (~15 KB of pure Python, negligible) unless excluded with `.samignore` or `voice` stays separate. Handlers use package paths like `consensus.handler.<fn>`.
2. **Option 2 — Individual `CodeUri: ../backend/consensus/` + Shared `AWS::Serverless::LayerVersion`:**
   - *Pros:* Strict folder separation.
   - *Cons:* SAM Layer Python structure requires `python/shared/...` layout (`BuildMethod: python3.11` Makefile or nested `python/` dir), which adds Windows SAM build complexity for zero hackathon benefit.
3. **Option 3 — Separate Self-Contained Package (`../backend/consensus/` with no external imports):**
   - *Pros:* Simplest `CodeUri` if Member 2 duplicates constants locally.
   - *Cons:* Violates blueprint `backend/shared/` (`models.py`, `constants.py`) single-source-of-truth design.

**Recommendation:** Keep Member 3 at `CodeUri: ../backend/voice/`. Use **Option 1 (`CodeUri: ../backend/`)** for Member 2's 3 Lambdas if `backend/consensus/` imports from `shared/` (pending Member 2 confirmation).

---

## 5. API Route Mapping & CORS Strategy

### A. Locked HTTP API Routes

| Method | Path | Target Resource | Request / Response Contract |
|---|---|---|---|
| `POST` | `/telemetry` | `TelemetryFunction` (M2) | Section 4 locked JSON (`vehicleId`, `corridorId`, `lat`, `lon`, `speedKmph`, `prevSpeedKmph`, `visibilityScore`, `timestampMs` -> `accepted`, `geohash`, `segmentState`, `previousState`, `stateChanged`, `consensusScore`, `activeVehiclesInSegment`, `falsePositiveSuppressed`, `suppressionReason`, `recommendedSpeedKmph`, `stepFunctionExecutionArn`, `processingLatencyMs`) |
| `GET` | `/corridor/{corridorId}/state` | `CorridorStateFunction` (M2) | Section 4 locked JSON (`corridorId`, `corridorName`, `generatedAtMs`, `overallStatus`, `segments[]`) |
| `POST` | `/voice/alert` | `VoiceAlertFunction` (M3) | Section 4 locked JSON (`corridorId`, `geohash`, `state`, `language`, `distanceMeters`, `recommendedSpeedKmph` -> `language`, `voiceId`, `alertText`, `audioBase64`, `mimeType`, `cached`, `latencyMs`) |
| `POST` | `/corridor/{corridorId}/reset` | `CorridorResetFunction` (M2) | Clears simulated telemetry for `corridorId` *(response JSON pending M2 confirmation)* |

### B. CORS Strategy (API Gateway HTTP API vs Lambda-Level CORS)

- **Strategy:** Configure **API Gateway HTTP API `CorsConfiguration`** directly on `ZeroVisHttpApi`:
  - `AllowMethods`: `["GET", "POST", "OPTIONS"]`
  - `AllowHeaders`: `["Content-Type", "Authorization", "X-Amz-Date", "X-Api-Key", "X-Amz-Security-Token"]`
  - `AllowOrigins`: Parameterized in `template.yaml` (`AllowedOrigins` parameter defaulting to `http://localhost:5173` during initial dev, updated/extended with the exact `https://<app-id>.amplifyapp.com` origin once Amplify is provisioned; `*` may be used temporarily during local/dev integration if no credentials/cookies are sent).
  - `MaxAge`: `3600`
- **Explicit `OPTIONS` Route?** **Not required.** When `CorsConfiguration` is defined on API Gateway HTTP API (v2), API Gateway handles `OPTIONS` preflight requests automatically at the edge (lower latency, zero Lambda invocations/cold starts). Member 3's internal `OPTIONS` check and `CORS_HEADERS` inside `backend/voice/handler.py` remain harmless and provide belt-and-suspenders compatibility if invoked directly.
- **Important HTTP API v2 Behavior:** API Gateway HTTP API with `CorsConfiguration` validates `Origin` and applies its configured `Access-Control-Allow-*` headers on responses. Verify in Stage 4 that `AllowOrigins` includes both `http://localhost:5173` and the live Amplify HTTPS origin so API Gateway never drops CORS headers for the browser.

### C. Throttling & Reset Endpoint Protection

Because Cognito is excluded, all endpoints are public:
- **HTTP API Stage Throttling (`DefaultStageSettings`):** Set conservative rate/burst limits (e.g., `ThrottlingRateLimit: 25` req/s, `ThrottlingBurstLimit: 50` req) to prevent runaway loops or accidental spam from inflating Polly or Step Functions charges.
- **Reset Endpoint Protection:** Restrict `/corridor/{corridorId}/reset` to allowlisted simulation corridor IDs (e.g., `yamuna-expressway` and any demo corridors defined in `backend/shared/constants.py`), return `400`/`403` for unknown corridors, and optionally support an optional `X-Demo-Reset-Token` or strict rate limit if needed (must stay compatible with Member 4's 1-click Reset button without breaking CORS or requiring login).

---

## 6. DynamoDB Schemas & Retention Distinction

### Table 1: `FogTelemetryEvents`
- **Keys:** `PK` (String): `CORRIDOR#<corridorId>#GH#<geohash>`, `SK` (String): `TS#<timestampMs>#VEH#<vehicleId>`
- **Billing:** `PAY_PER_REQUEST`
- **TTL:** Enabled on `expiresAt` (Number — Epoch seconds `now + 600`)
- **Attributes:** `vehicleId`, `lat`, `lon`, `speedKmph`, `prevSpeedKmph`, `visibilityScore`, `timestampMs`, `expiresAt`

### Table 2: `CorridorSegmentState`
- **Keys:** `PK` (String): `CORRIDOR#<corridorId>`, `SK` (String): `GH#<geohash>`
- **Billing:** `PAY_PER_REQUEST`
- **Attributes:** `kmMarker`, `centerLat`, `centerLon`, `state` (`CLEAR | PATCHY_FOG | PILEUP_RISK`), `consensusScore`, `activeVehicleCount`, `avgSpeedKmph`, `recommendedSpeedKmph`, `lastUpdatedMs`, `lastExecutionArn` *(plus proposed `stateVersion` — see Section 9)*

### Critical Distinction: 180s Active Consensus Window vs 600s DynamoDB TTL
- **180-second active consensus window (Application Logic — Member 2):** Enforced strictly in Python (`now_ms - timestampMs <= 180_000`) when computing spatial-temporal risk and exponential decay (`exp(-0.01155 * age_seconds)`).
- **600-second DynamoDB TTL (Storage Cleanup — Member 1):** Sets `expiresAt = now_sec + 600` for automatic storage garbage collection.
- **Why they are separate:** DynamoDB TTL deletion is **asynchronous and best-effort** (AWS documentation notes expired items can take up to 48 hours to be physically deleted). Therefore, application code **must never** rely on TTL to exclude stale pings from consensus math; keeping `expiresAt = now + 600` also preserves recent telemetry long enough (~10 minutes) for judges to inspect live DynamoDB items in the AWS Console during the demo video!

---

## 7. Environment Variable Contracts

> **Rule:** Never set `AWS_REGION` manually in `template.yaml` — AWS Lambda injects `AWS_REGION` automatically.

| Variable Name | Status | Assigned Functions | Purpose |
|---|---|---|---|
| `MOCK_POLLY` | **Verified (M3)** | `VoiceAlertFunction` | Set to `"false"` in `template.yaml` for live Amazon Polly speech synthesis |
| `TELEMETRY_TABLE_NAME` | **Proposed (Pending M2)** | `TelemetryFunction`, `CorridorResetFunction` | Name of `FogTelemetryEvents` DynamoDB table |
| `CORRIDOR_STATE_TABLE_NAME` | **Proposed (Pending M2)** | `TelemetryFunction`, `CorridorStateFunction`, `CorridorResetFunction` | Name of `CorridorSegmentState` DynamoDB table |
| `STATE_MACHINE_ARN` | **Blueprint-named / Proposed for M2** | `TelemetryFunction` only | ARN of `FogEscalationStateMachine` for `states:StartExecution` |
| `TELEMETRY_TTL_SECONDS` | **Proposed (Pending M2)** | `TelemetryFunction` | Default `"600"` matching locked `expiresAt = now + 600` |
| `LOG_LEVEL` | **Proposed** | All 4 Lambdas | `"INFO"` for structured JSON CloudWatch observability |

---

## 8. AWS Step Functions Specification (`FogEscalationStateMachine`)

- **Definition File:** `infra/statemachine/fog_escalation.asl.json`
- **Type:** `STANDARD` (required for visual execution graph & execution history in AWS Console)
- **Locked Input Payload:**
  ```json
  {
    "corridorId": "yamuna-expressway",
    "geohash": "ttnf2g",
    "previousState": "PATCHY_FOG",
    "newState": "PILEUP_RISK",
    "consensusScore": 0.87,
    "activeVehicles": 4,
    "recommendedSpeedKmph": 25,
    "timestampMs": 1766025600000
  }
  ```

### State-by-State Design (Preserving Locked State Names)

1. **`EvaluateSeverity` (`Type: Choice`)**
   - **Input:** Full execution payload (`$.newState`).
   - **Routing:**
     - `$.newState == "PATCHY_FOG"` -> `TransitionToPatchyFog`
     - `$.newState == "PILEUP_RISK"` -> `TransitionToPileupRisk`
     - `$.newState == "CLEAR"` -> `RecoverToClear`
     - `Default` -> `InvalidStateTransition` (Fail state) or `Done` *(see invalid transition handling below)*.
2. **`TransitionToPatchyFog` / `TransitionToPileupRisk` / `RecoverToClear` (`Type: Pass`)**
   - **Input:** Validated transition payload.
   - **Action:** Attaches transition classification metadata (`severityTier`, `transitionLabel`, `alertPriority`) via `Parameters` + `ResultPath: "$.transitionMeta"`, preserving original fields and making each branch clearly visible as green nodes in the AWS Console graph.
   - **Next:** `UpdateCorridorState`.
3. **`UpdateCorridorState` (`Type: Task` — Direct DynamoDB SDK Integration)**
   - **Resource:** `arn:aws:states:::dynamodb:updateItem`
   - **IAM Required:** `dynamodb:UpdateItem` scoped to `CorridorSegmentState` ARN.
   - **Proposed Action (Pending Team Confirmation on State Ownership):** Updates audit/workflow metadata on `CorridorSegmentState` (`PK = CORRIDOR#<corridorId>`, `SK = GH#<geohash>`) — e.g., `lastExecutionArn = $$.Execution.Id`, `lastWorkflowTransition = $.transitionMeta.transitionLabel`, `lastWorkflowUpdatedMs = $.timestampMs` — **guarded by a `ConditionExpression`** (`attribute_exists(PK) AND (attribute_not_exists(lastUpdatedMs) OR lastUpdatedMs <= :ts)`) so an older async execution **never** overwrites a newer state or recreates a reset-deleted item!
   - **Error Handling / Retries:** Retry on `DynamoDB.ProvisionedThroughputExceededException` / `States.TaskFailed` (max 2 retries, exponential backoff); `Catch` `DynamoDB.ConditionalCheckFailedException` -> transition cleanly to `LogEscalationMetric` (treat superseded/reset condition as non-fatal no-op!).
   - **Next:** `LogEscalationMetric`.
4. **`LogEscalationMetric` (`Type: Task` — Direct CloudWatch SDK Integration)**
   - **Resource:** `arn:aws:states:::aws-sdk:cloudwatch:putMetricData`
   - **IAM Required:** `cloudwatch:PutMetricData` (scoped via `Condition: StringEquals: cloudwatch:namespace: ZeroVis/Corridor`).
   - **Action:** Publishes custom metric `StateTransitionCount` (Namespace: `ZeroVis/Corridor`, Dimensions: `CorridorId`, `NewState`) and `ConsensusScore` (`$.consensusScore`).
   - **Error Handling:** Retry 2x; `Catch` `States.ALL` -> `Done` so a metric hiccup never fails the workflow visually.
   - **Next:** `Done`.
5. **`Done` (`Type: Succeed`)**
   - Marks execution `SUCCEEDED` cleanly in Step Functions Console.

**Duplicate Executions & Invalid Transitions:**
- `EvaluateSeverity` `Default` should route to a dedicated `InvalidTransition` (`Fail`) state (or alert/log) so malformed payloads (`newState = "UNKNOWN"`) fail fast and visibly rather than silently corrupting state.
- Duplicate executions can be prevented by Member 2 using deterministic/idempotent execution names (`f"{corridorId}-{geohash}-{timestampMs}-{newState}"` sanitized to <= 80 chars) or only calling `start_execution` when a conditional `CorridorSegmentState` transition succeeds.

---

## 9. Architectural Risk Resolution (Infra vs Application Logic)

### 1. State Ownership (`CorridorSegmentState`)
- **Problem:** Both `TelemetryFunction` and `FogEscalationStateMachine` (`UpdateCorridorState`) touch `CorridorSegmentState`.
- **Proposed Solution (Pending M2 Approval):**
  - **Authoritative State Writer (`TelemetryFunction`):** Computes consensus synchronously, writes `state`, `consensusScore`, `activeVehicleCount`, `avgSpeedKmph`, `recommendedSpeedKmph`, `lastUpdatedMs`, `stateVersion`, and `lastExecutionArn` to `CorridorSegmentState` so `GET /corridor/{corridorId}/state` is immediately consistent within milliseconds.
  - **Orchestrator & Auditor (`FogEscalationStateMachine`):** Validates the transition path (`EvaluateSeverity -> TransitionTo*`), performs a **conditional metadata/audit update** in `UpdateCorridorState` (requiring item existence + `lastUpdatedMs <= :ts`), and emits `LogEscalationMetric` to CloudWatch.

### 2. Concurrent Updates & Out-of-Order Executions
- **Why Timestamp Alone Is Insufficient:** Two vehicles in the same segment can emit pings with identical `timestampMs` (or clock skew) in parallel Lambda invocations.
- **Proposed Solution (Pending M2 Approval):**
  - Add a monotonically increasing `stateVersion` (Number, incremented atomically on write: `SET stateVersion = if_not_exists(stateVersion, :zero) + :one`) on `CorridorSegmentState`.
  - `TelemetryFunction` uses a conditional update (`attribute_not_exists(stateVersion) OR stateVersion = :expectedVersion`) with a short optimistic-locking retry (1–2 retries on `ConditionalCheckFailedException`) before deciding `stateChanged == True` and starting Step Functions.
  - Pass `timestampMs` (and optionally `stateVersion` if M2 agrees; note locked SFN input fields must remain intact) so `UpdateCorridorState` only updates metadata if `attribute_exists(PK) AND lastUpdatedMs <= :ts`.

### 3. Reset Behavior (`POST /corridor/{corridorId}/reset`)
- **Partition Discovery Problem:** `FogTelemetryEvents` has `PK = CORRIDOR#<corridorId>#GH#<geohash>`. DynamoDB cannot `Query` by a `PK` prefix.
- **Resolution (Application Logic — M2 + Infra Verification):**
  1. `CorridorResetFunction` queries `CorridorSegmentState` (`PK = CORRIDOR#<corridorId>`) with full DynamoDB **pagination** (`LastEvaluatedKey` loop) to collect all `<geohash>` keys.
  2. *(Orphan Prevention)* Also check known corridor geohashes from `backend/shared/constants.py` so telemetry partitions left behind without a `CorridorSegmentState` row are also discovered and deleted!
  3. Query each `CORRIDOR#<corridorId>#GH#<geohash>` partition in `FogTelemetryEvents` (paginated) and `batch_writer` delete all items, then delete the items in `CorridorSegmentState`.
  4. **In-Flight Executions:** Because `UpdateCorridorState` uses `ConditionExpression: attribute_exists(PK)`, any Step Functions execution still in-flight when Reset deletes `CorridorSegmentState` will get `ConditionalCheckFailedException`, catch it gracefully, and **not** recreate deleted state!
  5. **Idempotency & Scope:** Calling `/reset` twice returns `200 OK` cleanly (`deletedSegments: 0`). Restrict `corridorId` to allowlisted simulation corridors.

### 4. Other Consistency Issues (Infra vs App Ownership)

| Issue | Owner | Proposed Handling |
|---|---|---|
| Duplicate telemetry events (`same vehicleId + timestampMs`) | **Member 2 (App)** | Deterministic `SK = TS#<timestampMs>#VEH#<vehicleId>` naturally overwrites/deduplicates identical ping in `FogTelemetryEvents` (`PutItem` idempotency). |
| Unique vehicle counting | **Member 2 (App)** | Deduplicate by `vehicleId` (keeping latest ping per vehicle within `WINDOW_SEC = 180`) before computing `activeVehiclesInSegment` and consensus score. |
| Expired telemetry (`>180s`) | **Member 2 (App)** | Filter strictly in Python using `timestampMs`; never rely on async 600s DynamoDB TTL. |
| Stale hazard recovery (`PILEUP_RISK -> CLEAR`) | **Member 2 (App) + M4 (Simulator)** | When old pings exceed 180s or fresh clear pings arrive, `GET /state` or subsequent telemetry decays score and triggers `RecoverToClear`. *(Note: Phase 1 has no EventBridge cron; clarify with M2 whether `GET /state` performs read-time decay display or only `POST /telemetry` triggers recovery.)* |
| Missing `CorridorSegmentState` record | **Member 2 (App)** | Treat missing item as `previousState = "CLEAR"` on first telemetry; `GET /state` returns baseline `CLEAR` segments from `constants.py` or empty `segments: []` (confirm with M4). |
| False-positive wording (`1/3` vs `2` for `PATCHY_FOG`) | **Member 2 + M4 (App)** | Align UI badge and `suppressionReason` wording with thresholds (`MIN_UNIQUE_VEHICLES = 2` for `PATCHY_FOG`, `3` for `PILEUP_RISK`). |
| Invalid JSON / types | **Member 2 & M3 (App)** | Validate schema and return `400` JSON with CORS headers (already verified in M3 `handler.py`). |
| API abuse & excessive Polly calls | **Member 1 (Infra) + M3 (App)** | M1 enforces API Gateway stage throttling + `$5` Budget alarm; M3 already caches repeated alerts in-memory LRU. |

---

## 10. IAM & Security Specification

### A. Runtime IAM Permissions (Least Privilege)

| Principal | Allowed Actions | Scoped Resource(s) | Notes |
|---|---|---|---|
| `TelemetryFunction` Role | `dynamodb:PutItem`, `dynamodb:Query`, `dynamodb:GetItem` | `FogTelemetryEvents` ARN | Write/read recent pings |
| `TelemetryFunction` Role | `dynamodb:GetItem`, `dynamodb:PutItem`, `dynamodb:UpdateItem` | `CorridorSegmentState` ARN | Authoritative conditional state updates |
| `TelemetryFunction` Role | `states:StartExecution` | `FogEscalationStateMachine` ARN | Trigger workflow on `stateChanged == true` |
| `CorridorStateFunction` Role | `dynamodb:Query`, `dynamodb:GetItem` | `CorridorSegmentState` ARN (+ `FogTelemetryEvents` ARN only if M2 reads pings on `GET /state`) | Read-only state queries |
| `CorridorResetFunction` Role | `dynamodb:Query`, `dynamodb:BatchWriteItem`, `dynamodb:DeleteItem` | `FogTelemetryEvents` ARN & `CorridorSegmentState` ARN | Simulation reset only |
| `VoiceAlertFunction` Role | `polly:SynthesizeSpeech` | `*` | Confirmed by M3; Polly does not support resource-level ARNs |
| All 4 Lambdas | `AWSLambdaBasicExecutionRole` | `arn:aws:logs:ap-south-1:<acct>:log-group:/aws/lambda/zerovis-*:*` | CloudWatch Logs |
| `FogEscalationStateMachine` Role | `dynamodb:UpdateItem` | `CorridorSegmentState` ARN | Conditional metadata/audit update |
| `FogEscalationStateMachine` Role | `cloudwatch:PutMetricData` | `*` (Condition: `cloudwatch:namespace = ZeroVis/Corridor`) | Transition metrics |
| `FogEscalationStateMachine` Role | `logs:CreateLogDelivery`, `logs:GetLogDelivery`, `logs:UpdateLogDelivery`, `logs:DeleteLogDelivery`, `logs:ListLogDeliveries`, `logs:PutResourcePolicy`, `logs:DescribeResourcePolicies`, `logs:DescribeLogGroups` | `*` (Standard AWS requirement for SFN CloudWatch log delivery) | Only needed if SFN `LoggingConfiguration` is attached |

### B. Deployment IAM Permissions (For Authorized Team Deployment Identity)

The authorized team account administrator must provision a scoped deployment identity (or temporary STS role credentials where supported; **IAM Identity Center is not required**) with permissions to manage:
- **CloudFormation & SAM Artifacts:** `cloudformation:*` on stack `zerovis*`, `s3:*` on SAM managed deployment bucket (`aws-sam-cli-managed-default-*`).
- **Core Stack Resources:** `apigateway:*` (HTTP API v2), `lambda:*`, `dynamodb:*` (scoped to `FogTelemetryEvents` / `CorridorSegmentState`), `states:*` (Step Functions), `logs:*` (CloudWatch LogGroups), `iam:CreateRole`, `iam:DeleteRole`, `iam:AttachRolePolicy`, `iam:PutRolePolicy`, `iam:PassRole` (scoped to `zerovis-*` roles).
- **Frontend & Guardrails:** `amplify:*` (app `zerovis`), `budgets:*` (creating `$5` budget alarm).

---

## 11. AWS Account & Deployment Restrictions

- **Personal Free Plan vs Shared Team Account:** Member 1's personal AWS Free Plan restricts IAM Identity Center (AWS SSO). This does **not** block SAM or IAM—standard IAM users or temporary STS role credentials work natively with `aws configure` and `sam deploy`. However, per Section 3 of the blueprint, the team must deploy to **one designated shared AWS account (`ap-south-1`)** where Winter Hacks `$100` credits are applied.
- **Pre-Deployment Checklist for Authorized Account Administrator:**
  1. Designate the single shared `ap-south-1` AWS account and apply the team `$100` Winter Hacks credit code.
  2. Enable MFA on the root user and do **not** use root credentials for CLI deployment.
  3. Create an **$5 AWS Budgets Cost Alarm** (notifying all teammates' emails) — **important:** AWS Budget alerts notify via email/SNS and **do not automatically impose a hard spending limit** or stop services when $5 is exceeded.
  4. Provision a scoped deployment IAM identity (preferring temporary role-based credentials via STS `AssumeRole` where supported, or a scoped least-privilege IAM user with no console root rights) and share credentials securely outside Git.
  5. Confirm GitHub repository access (`saisushwanth17-dot/winter-hacks-fog-mesh`) for AWS Amplify app `zerovis`.

---

## 12. CloudWatch & Observability Specification

- **Lambda Structured JSON Logs:** Member 3 already emits single-line JSON logs (`service`, `event`, `requestId`, `corridorId`, `geohash`, `state`, `voiceId`, `cached`, `latencyMs`, `statusCode`). Member 2 should match this pattern (logging `consensusScore`, `activeVehiclesInSegment`, `stateChanged`, `falsePositiveSuppressed`, `stepFunctionExecutionArn`, `processingLatencyMs`) for crisp demo traces.
- **Step Functions Execution Logs:** Enable `LoggingConfiguration` (`Level: ALL` or `ERROR`/`EXECUTION`, `IncludeExecutionData: true`) to a dedicated `/aws/vendedlogs/states/zerovis-fog-escalation` log group (or rely on Standard execution history + `LogEscalationMetric` if log-delivery policy limits arise).
- **Custom Metrics & Failure Tracking:** Track `StateTransitionCount` and `ConsensusScore` via `LogEscalationMetric`, plus standard Lambda `Errors`/`Duration` and API Gateway `4XXError`/`5XXError` for API and Polly failures.
- **Log Retention & Data Hygiene:** Set explicit `RetentionInDays: 14` on CloudWatch LogGroups to avoid unbounded log storage. **Never** log AWS credentials, auth tokens, full Base64 MP3 audio blobs (already avoided by M3!), or sensitive PII.

---

## 13. Amplify Deployment Specification

- **App Name:** `zerovis` | **Root Directory:** `frontend/` | **Branch:** Pending team confirmation (`main` or `dev`).
- **Frontend Status:** `frontend/` currently contains only `.gitkeep`; `package.json`, `vite.config.*`, and `amplify.yml` do not exist yet (do not invent build commands until Member 4 pushes `frontend/`).
- **Integration Flow:**
  1. Deploy backend stack `zerovis` in `ap-south-1` -> obtain SAM output `ApiBaseUrl`.
  2. Set `VITE_API_BASE_URL=<ApiBaseUrl>` in AWS Amplify Environment Variables (per Member 4 blueprint).
  3. Trigger Amplify build -> obtain live `https://<app-id>.amplifyapp.com` URL.
  4. Update `AllowedOrigins` parameter on `zerovis` SAM stack to include the exact Amplify origin (alongside `http://localhost:5173`) and redeploy `infra/template.yaml` (or validate `*` if temporary dev mode).

---

## 14. CloudFormation Dependency Analysis (Circular Dependency Prevention)

**Potential Cycle Trap:**  
`TelemetryFunction` needs `STATE_MACHINE_ARN` (`!Ref FogEscalationStateMachine`) in its environment variables and IAM policy. If `FogEscalationStateMachine` were to invoke `TelemetryFunction` (or reference an IAM role tied to `TelemetryFunction`), CloudFormation would fail with a **Circular Dependency** error.

**Dependency-Safe Acyclic DAG Design:**
1. **Tier 1 (Independent Stateful Resources):** `FogTelemetryEventsTable`, `CorridorSegmentStateTable`, and explicit `AWS::Logs::LogGroup` resources.
2. **Tier 2 (Workflow Layer):** `FogEscalationStateMachineRole` (references only `CorridorSegmentStateTable` ARN + CloudWatch) -> `FogEscalationStateMachine` (uses `DefinitionSubstitutions` for `CorridorStateTableName: !Ref CorridorSegmentStateTable`; **zero references to any Lambda function**).
3. **Tier 3 (Compute & API Layer):**
   - `TelemetryFunction` -> depends on Tier 1 tables + Tier 2 `FogEscalationStateMachine`.
   - `CorridorStateFunction` & `CorridorResetFunction` -> depend only on Tier 1 tables.
   - `VoiceAlertFunction` -> depends only on CloudWatch LogGroup + `polly:SynthesizeSpeech`.
   - `ZeroVisHttpApi` -> binds to the 4 Lambda functions cleanly.

Result: Strictly directed acyclic graph (DAG) with zero circular references.

---

## 15. Required Deployment Outputs

- **Required (Locked Names):**
  - `ApiBaseUrl` — Base HTTPS endpoint of `ZeroVisHttpApi` (for Member 4 `VITE_API_BASE_URL`).
  - `StateMachineArn` — ARN of `FogEscalationStateMachine` (for quick CLI/console verification).
- **Optional Helper Outputs (Recommended for Stage 2/3 Verification):**
  - `FogTelemetryEventsTableName`, `CorridorSegmentStateTableName`, `VoiceAlertFunctionName`, `TelemetryFunctionName` (makes Day 3 CLI inspection and CloudWatch log tailing effortless without altering the two required output names).

---

## 16. Pending Team Decisions & Stage 2 Plan

### Decisions Requiring Team Approval Before Stage 2/3
1. **Member 2 Handler Names & `CodeUri`:** Confirm `handler.py` function names for `/telemetry`, `/state`, `/reset`, and approve `CodeUri: ../backend/` if `shared/` is imported.
2. **Member 2 Environment Variable Names:** Confirm `TELEMETRY_TABLE_NAME`, `CORRIDOR_STATE_TABLE_NAME`, `STATE_MACHINE_ARN`, `TELEMETRY_TTL_SECONDS`, `LOG_LEVEL`.
3. **State Ownership & `stateVersion`:** Confirm `TelemetryFunction` as authoritative state writer with conditional `stateVersion` updates, and Step Functions `UpdateCorridorState` as conditional audit/metadata updater.
4. **`POST /corridor/{corridorId}/reset` Contract:** Lock response JSON and confirm 2-table paginated discovery + deletion behavior + allowlisted `corridorId` guard.
5. **Amplify Deployment Branch & Shared AWS Account:** Confirm designated `ap-south-1` AWS account owner and whether Amplify tracks `main` or `dev`.

### Stage 2 Implementation Plan (Upon Approval)
1. Remediate local tools manually (`aws` CLI v2 install, add SAM CLI to `PATH`, set `git config --global http.sslBackend openssl`).
2. Author `infra/statemachine/fog_escalation.asl.json` preserving all 7 locked state names.
3. Author `infra/template.yaml` for stack `zerovis` with `VoiceAlertFunction` wired immediately to verified `../backend/voice/` (`handler.lambda_handler`) and M2 resources cleanly parameterized/stub-ready once M2 confirms contracts.
4. Validate offline via `sam validate --lint` (or `sam validate`) with zero cloud deployment until Stage 3 team readiness.
