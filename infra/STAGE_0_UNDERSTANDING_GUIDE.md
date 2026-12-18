# Stage 0 Understanding Guide — Member 1 (AWS Infra, Deployment & Step Functions)

**Project:** Winter Hacks 2026 — Impact Titans (*Expressway Black-Fog Convoy & Micro-Visibility Mesh*)  
**Team Code:** `4FA66F` | **Region:** `ap-south-1` (Mumbai) | **Branch:** `feat/infra-aws` | **Owned Folder:** `infra/`

---

## 1. Your Role Explained Simply (Beginner-Friendly)

Think of our project like a hospital emergency system for highways:
- **Member 2 (Consensus Engine)** is the **doctor** doing the math to decide if there is a real fog pile-up or just one parked truck.
- **Member 3 (Voice Engine)** is the **announcer** turning that danger alert into a calm Hindi/English voice warning.
- **Member 4 (Frontend Simulator & HUD)** is the **dashboard screen** inside the car and the traffic simulator.
- **You — Member 1 (AWS Infrastructure, Deployment & Step Functions Owner)** — are the **city builder and traffic-control wiring engineer**. You build the cloud road network, databases, security permissions, orchestration workflow, and public web hosting so all four parts connect reliably in AWS Mumbai (`ap-south-1`) with **one command (`sam deploy`)**.

### What "Infrastructure as Code (IaC)" & AWS SAM Mean
Instead of clicking 50 buttons manually in the AWS Console (which is slow and easy to break), you describe every AWS resource in a single blueprint file: `infra/template.yaml` using **AWS SAM (Serverless Application Model)**. When you run `sam build` and `sam deploy`, AWS CloudFormation reads that YAML file and builds all APIs, databases, functions, permissions, and workflows automatically and repeatably.

---

## 2. How the 6 Core AWS Services Fit Together

Every service below is **mandatory** for the MVP and must appear in our `< 3:00` demo video:

| # | AWS Service | Simple Explanation | Exact Role in Our Project |
|---|-------------|--------------------|---------------------------|
| 1 | **AWS Amplify** | Managed website hosting for React/Vite apps | Hosts Member 4's `frontend/` web app on a public HTTPS URL (`https://...amplifyapp.com`) so judges can test it directly. |
| 2 | **Amazon API Gateway (HTTP API)** | The "front door" for web requests | Exposes our 4 HTTPS endpoints (`POST /telemetry`, `GET /corridor/{corridorId}/state`, `POST /voice/alert`, `POST /corridor/{corridorId}/reset`) with CORS enabled so the browser is allowed to call them. |
| 3 | **AWS Lambda (Python 3.11+)** | Serverless functions that run only when called | Runs 4 Python functions: telemetry ingestion + consensus math, corridor state polling, demo reset (Member 2), and voice synthesis (Member 3). Zero idle server cost. |
| 4 | **Amazon DynamoDB** | Fast NoSQL cloud database | Stores raw vehicle pings (`FogTelemetryEvents` with automatic TTL expiry) and live highway segment status (`CorridorSegmentState`) using `PAY_PER_REQUEST` billing. |
| 5 | **AWS Step Functions (Standard)** | Visual state-machine orchestrator | Runs `FogEscalationStateMachine` whenever a highway segment changes state (`CLEAR -> PATCHY_FOG -> PILEUP_RISK`). Produces the **green visual execution graph** in the AWS Console that proves our AWS architecture in the demo video! |
| 6 | **Amazon Polly** | Text-to-speech AI service | Converts Member 3's short SSML warnings into natural Hindi/Indian English MP3 audio (`Kajal` neural / `Aditi` fallback) returned as Base64 for sub-2s browser playback. |

**Supporting Cloud Services You Also Configure:**
- **AWS IAM (Least-Privilege Roles):** Gives each Lambda and Step Function *only* the exact permissions it needs (DynamoDB access to our 2 tables, `states:StartExecution` on our state machine, `polly:SynthesizeSpeech`).
- **Amazon CloudWatch Logs:** Captures structured JSON logs from Lambda (and optionally Step Functions) so we can show real latency and consensus traces in the demo video.
- **AWS Budgets:** Triggers a **$5 / Zero-Spend alarm** on the shared deployment account so no accidental loop can waste credits.

### End-to-End Request Flow
1. Driver/Simulator (`Amplify` React UI) sends vehicle speed + GPS + visibility to `API Gateway` (`POST /telemetry`).
2. Consensus `Lambda` calculates GeoHash + time-decayed risk score, writes ping to `FogTelemetryEvents`, updates `CorridorSegmentState`, and—if state changed—starts `FogEscalationStateMachine` in `Step Functions`.
3. UI polls `GET /corridor/{corridorId}/state` to update the highway map.
4. When escalation occurs, UI calls `POST /voice/alert` -> Voice `Lambda` calls `Amazon Polly` -> returns Base64 MP3 -> Driver Audio HUD speaks the warning in Hindi/English.

---

## 3. Extracted Member 1 Responsibilities (From Blueprint)

1. **Owned Folder & Git Rules:**
   - Work on branch `feat/infra-aws` and only modify files inside `infra/` until Day 3 Integration.
   - All commits must fall inside Dec 17–20, 2026. Never push pre-hackathon code.
2. **Core Infrastructure (`infra/template.yaml`):**
   - Region: `ap-south-1` (Mumbai).
   - **HTTP API Gateway** with permissive CORS (supporting Amplify URL and `http://localhost:5173`) and the 4 locked routes.
   - **Two DynamoDB `PAY_PER_REQUEST` tables:** `FogTelemetryEvents` (with TTL enabled on `expiresAt`) and `CorridorSegmentState`.
   - **Four Python 3.11+ Lambda functions** pointing to `../backend/consensus/` and `../backend/voice/` with environment variables for DynamoDB table names and `STATE_MACHINE_ARN`.
   - **Standard Step Functions State Machine** (`FogEscalationStateMachine`) defined in `infra/statemachine/fog_escalation.asl.json` with visually readable states:
     `EvaluateSeverity` (Choice) -> `TransitionToPatchyFog` / `TransitionToPileupRisk` / `RecoverToClear` -> `UpdateCorridorState` -> `LogEscalationMetric` -> `Done`.
   - **Minimal IAM policies** for DynamoDB CRUD, `states:StartExecution`, and `polly:SynthesizeSpeech`.
   - **SAM Outputs:** `ApiBaseUrl` and `StateMachineArn`.
3. **Observability, Hosting & Cost Guardrails:**
   - Structured JSON logging support in CloudWatch.
   - AWS Amplify hosting connected to `frontend/`.
   - `$5` AWS Budget alarm on the single shared deployment account.
4. **No Docker / No LocalStack:**
   - Use pure Python zip Lambdas + `sam validate`, `sam build`, `sam deploy`.
5. **Definition of Done (Day 2 Afternoon):**
   - `sam deploy` succeeds cleanly in `ap-south-1` and prints a live `ApiBaseUrl` for Member 4's `.env`.

---

## 4. Locked Section 4 Contracts (DO NOT ALTER)

### A. Four Locked HTTP API Endpoints

1. **`POST /telemetry`**
   - **Request JSON:**
     ```json
     {
       "vehicleId": "VEH-UP16-042",
       "corridorId": "yamuna-expressway",
       "lat": 28.2145,
       "lon": 77.5621,
       "speedKmph": 14.5,
       "prevSpeedKmph": 88.0,
       "visibilityScore": 0.12,
       "timestampMs": 1766025600000
     }
     ```
   - **Response JSON (`200 OK`):**
     ```json
     {
       "accepted": true,
       "geohash": "ttnf2g",
       "corridorId": "yamuna-expressway",
       "segmentState": "PILEUP_RISK",
       "previousState": "PATCHY_FOG",
       "stateChanged": true,
       "consensusScore": 0.87,
       "activeVehiclesInSegment": 4,
       "falsePositiveSuppressed": false,
       "suppressionReason": null,
       "recommendedSpeedKmph": 25,
       "stepFunctionExecutionArn": "arn:aws:states:ap-south-1:123456789012:execution:FogEscalation:exec-01",
       "processingLatencyMs": 42
     }
     ```
     *(Single parked car returns `segmentState: "CLEAR"`, `falsePositiveSuppressed: true`, `suppressionReason: "Insufficient independent vehicles (1/3 required)"`.)*

2. **`GET /corridor/{corridorId}/state`**
   - **Response JSON (`200 OK`):**
     ```json
     {
       "corridorId": "yamuna-expressway",
       "corridorName": "Yamuna Expressway (Greater Noida -> Agra)",
       "generatedAtMs": 1766025605000,
       "overallStatus": "PILEUP_RISK",
       "segments": [
         {
           "geohash": "ttnf2g",
           "kmMarker": 42.5,
           "center": { "lat": 28.2145, "lon": 77.5621 },
           "state": "PILEUP_RISK",
           "consensusScore": 0.87,
           "activeVehicleCount": 4,
           "avgSpeedKmph": 16.2,
           "recommendedSpeedKmph": 25,
           "lastUpdatedMs": 1766025600000,
           "lastExecutionArn": "arn:aws:states:ap-south-1:123456789012:execution:FogEscalation:exec-01"
         }
       ]
     }
     ```

3. **`POST /voice/alert`**
   - **Request JSON:**
     ```json
     {
       "corridorId": "yamuna-expressway",
       "geohash": "ttnf2g",
       "state": "PILEUP_RISK",
       "language": "hi-IN",
       "distanceMeters": 400,
       "recommendedSpeedKmph": 25
     }
     ```
   - **Response JSON (`200 OK`):**
     ```json
     {
       "language": "hi-IN",
       "voiceId": "Kajal",
       "alertText": "Chetavni! Aage 400 meter mein ghana kohra aur pile-up khatra hai. Raftar 25 karein aur hazard light jalayein.",
       "audioBase64": "//uQxAAAAAAAAAAAAAAAAAAAAAA...",
       "mimeType": "audio/mpeg",
       "cached": false,
       "latencyMs": 310
     }
     ```

4. **`POST /corridor/{corridorId}/reset`**
   - Clears simulated telemetry for `corridorId` for clean 1-click replay. *(Exact request/response JSON not yet defined in Section 4 — see Section 7 below.)*

### B. Locked DynamoDB Table Schemas

- **Table 1: `FogTelemetryEvents`**
  - `PK` (String): `CORRIDOR#<corridorId>#GH#<geohash>`
  - `SK` (String): `TS#<timestampMs>#VEH#<vehicleId>`
  - Attributes: `vehicleId`, `lat`, `lon`, `speedKmph`, `prevSpeedKmph`, `visibilityScore`, `timestampMs`, `expiresAt` (Number — Epoch seconds `now + 600`, TTL enabled)
- **Table 2: `CorridorSegmentState`**
  - `PK` (String): `CORRIDOR#<corridorId>`
  - `SK` (String): `GH#<geohash>`
  - Attributes: `kmMarker`, `centerLat`, `centerLon`, `state` (`CLEAR | PATCHY_FOG | PILEUP_RISK`), `consensusScore`, `activeVehicleCount`, `avgSpeedKmph`, `recommendedSpeedKmph`, `lastUpdatedMs`, `lastExecutionArn`

### C. Locked Step Functions Input Payload (`FogEscalationStateMachine`)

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

---

## 5. Dependencies on Members 2, 3, and 4

| Teammate | What Member 1 Needs From Them | What They Need From Member 1 |
|----------|-------------------------------|------------------------------|
| **Member 2** (`backend/shared/`, `backend/consensus/`, `backend/local_dev/`) | Exact Lambda handler names in `backend/consensus/handler.py` (for `/telemetry`, `/corridor/{corridorId}/state`, `/corridor/{corridorId}/reset`); exact env var names expected for DynamoDB tables and Step Functions ARN; confirmation of how `backend/shared/` is imported & packaged; `requirements.txt` (pure Python/`boto3` only). | Deployed `FogTelemetryEvents` & `CorridorSegmentState` tables, `FogEscalationStateMachine` ARN, and `template.yaml` env var wiring + IAM permissions (`dynamodb:*` on those 2 tables, `states:StartExecution`). |
| **Member 3** (`backend/voice/`) | Exact Lambda handler name in `backend/voice/handler.py`; `requirements.txt` keeping core Polly Lambda free of heavy stretch dependencies (`stretch_agent.py` isolated); confirmation of production env vars (`MOCK_POLLY=false`). | API Gateway route `POST /voice/alert`, IAM permission for `polly:SynthesizeSpeech`, CORS headers on gateway/responses. |
| **Member 4** (`frontend/`) | Final Amplify build configuration (`frontend/` root, Vite `dist/` output, Node 20+) and list of any custom request headers if needed for CORS. | Live `ApiBaseUrl` from SAM Outputs to set `VITE_API_BASE_URL`, permissive CORS for `http://localhost:5173` and Amplify HTTPS origin, Amplify hosting connected to `frontend/`. |

---

## 6. Stage 0 Audit Results (Observed on `2026-12-17`)

### Repository Status
- **Active branch:** `feat/infra-aws` (clean working tree; no uncommitted changes).
- **Branches present:** `dev`, `feat/infra-aws`, `remotes/origin/dev`, `remotes/origin/main`.
- **Remote:** `origin -> https://github.com/saisushwanth17-dot/winter-hacks-fog-mesh`.
- **Commit history:** Single commit `02362c6 2026-12-17 11:29:53 +0530 chore: initialize Winter Hacks 2026 monorepo skeleton` (inside official Dec 17–20 window).
- **Existing files:** Only `.gitignore`, `README.md`, and empty `.gitkeep` placeholders inside `backend/consensus/`, `backend/local_dev/`, `backend/shared/`, `backend/voice/`, `docs/`, `frontend/`, and `infra/`. No application or infrastructure code exists yet.

### Local Tooling Status (No Installations Performed)

| Tool | Blueprint Requirement | Observed Status | Action Needed |
|------|-----------------------|-----------------|---------------|
| **Git** | YES | Installed on PATH: `git version 2.55.0.windows.3` | Ready |
| **Python** | Python 3.11+ | Python `3.13.14` (`python`) and `3.13.7` (`py`) installed; **Python 3.11 is NOT installed** | Install Python 3.11 OR agree with team to use `python3.13` in SAM |
| **uv** | YES | **Not on PATH** directly, but installed as Python module `uv 0.13.17` (`python -m uv`) | Add Scripts dir to PATH or use `python -m uv` |
| **AWS CLI v2** | YES | **NOT FOUND** on PATH or `C:\Program Files\Amazon\AWSCLIV2\aws.exe` | Install AWS CLI v2 (`winget install Amazon.AWSCLI`) |
| **AWS SAM CLI** | YES | **Installed** at `C:\Program Files\Amazon\AWSSAMCLI\bin\sam.cmd` (`SAM CLI, version 1.175.0`), **but NOT on current PATH** | Refresh terminal / add `C:\Program Files\Amazon\AWSSAMCLI\bin` to PATH |
| **gh CLI** | Recommended | NOT FOUND on PATH | Optional |
| **Docker** | NO (Skip) | Not checked / not needed | Keep skipped |

---

## 7. Architectural Findings: Inconsistencies, Race Conditions, IAM Risks & Blockers

### A. Blueprint Inconsistencies & Missing Specifications
1. **Lambda Handler Names Not Specified:** Section 4/5 requires 4 Python Lambdas pointing to `../backend/consensus/` and `../backend/voice/`, both mentioning `handler.py`, but the exact handler function names (e.g., `telemetry_handler`, `state_handler`, `reset_handler`, `voice_handler`) are not locked.
2. **Environment Variable Names Not Locked:** `STATE_MACHINE_ARN` is named in Member 2's prompt, but the exact env var names for `FogTelemetryEvents` and `CorridorSegmentState` table names are not specified.
3. **`backend/shared/` Packaging Gap in SAM:** Section 4 puts `models.py` and `constants.py` in `backend/shared/`, while Section 7 says Lambda `CodeUri` points to `../backend/consensus/` and `../backend/voice/`. In AWS SAM, `sam build` only packages files **inside** each function's `CodeUri`. If `consensus` or `voice` imports `shared`, it will fail in AWS Lambda unless packaged via a Lambda Layer (`AWS::Serverless::LayerVersion`) or `CodeUri: ../backend` with module handler paths (e.g., `consensus.handler.telemetry_handler`).
4. **`POST /corridor/{corridorId}/reset` Schema & DynamoDB Partition Key Problem:**
   - The response JSON for `/reset` is missing from Section 4.
   - More importantly, `FogTelemetryEvents` has `PK = CORRIDOR#<corridorId>#GH#<geohash>`. In DynamoDB, you **cannot** query by a `PK` prefix (`begins_with` only works on `SK`!). Therefore, `/reset` cannot directly query `FogTelemetryEvents` by `corridorId` alone—it must first query `CorridorSegmentState` (`PK = CORRIDOR#<corridorId>`) to discover all active `<geohash>` keys (or check known corridor segments) before deleting items from `FogTelemetryEvents`.
5. **False-Positive Badge Text vs Thresholds:** Page 8/13 displays `"1/3 vehicles"` while Page 12 sets `MIN_UNIQUE_VEHICLES = 2` for `PATCHY_FOG` and `3` for `PILEUP_RISK`. Team should keep badge wording consistent (`"1/2 required for Patchy Fog, 1/3 for Pileup"` or `"1/3 vehicles — Suppressed"` clarified as pileup consensus).
6. **Python 3.11 vs 3.13:** Blueprint says `Python 3.11+` (p.4) and `Python 3.11` (p.11/18). Without Docker, `sam build` looks for the exact Python executable matching `Runtime` (`python3.11`). Since only Python 3.13 is installed locally, `sam build` with `Runtime: python3.11` will fail unless Python 3.11 is installed or `Runtime: python3.13` is used (which AWS Lambda supports in `ap-south-1`).
7. **Step Functions `UpdateCorridorState` & `LogEscalationMetric` Implementation Unspecified:** Blueprint says "4 Python Lambda functions" (3 consensus + 1 voice), meaning `UpdateCorridorState` and `LogEscalationMetric` in Step Functions should use direct AWS SDK service integrations (or Pass/Log states) rather than adding a 5th Lambda—unless the team explicitly approves how Step Functions executes those states.

### B. State Ownership Conflicts & Async Race Conditions
1. **Dual-Writer Conflict on `CorridorSegmentState`:**
   - `POST /telemetry` Lambda synchronously decides `segmentState`, `consensusScore`, `recommendedSpeedKmph` and returns `stepFunctionExecutionArn` immediately.
   - Step Functions also includes `UpdateCorridorState`.
   - **Risk:** If 4 vehicles send pings 300ms apart (Button 2 demo), Execution #1 (`PATCHY_FOG`) can reach `UpdateCorridorState` *after* Execution #2 (`PILEUP_RISK`) and **overwrite the corridor back to `PATCHY_FOG`**!
   - **Recommended Design:** Make `POST /telemetry` Lambda the **single authoritative writer** of `state`, `consensusScore`, `activeVehicleCount`, and `lastExecutionArn` using a DynamoDB `ConditionExpression` (`attribute_not_exists(lastUpdatedMs) OR lastUpdatedMs <= :ts`). Have Step Functions `UpdateCorridorState` perform a conditional audit/state-stamp update (or update an escalation metadata attribute only if `timestampMs >= lastUpdatedMs`) so stale async workflows can never regress state.
2. **Concurrent Telemetry Pings Race:** Two simultaneous pings for the same GeoHash could both read `previousState = CLEAR` and fire duplicate Step Functions executions. Staggering simulator pings slightly (e.g., 300–500ms) + using conditional DynamoDB updates prevents duplicate transitions.
3. **Reset vs In-Flight Execution Race:** If `/reset` deletes `CorridorSegmentState` while a Step Functions execution is still running, `UpdateCorridorState` could recreate a stale item using `PutItem`/`UpdateItem` unless guarded by an existence check or reset timestamp.

### C. IAM Risks & Personal Free Plan Account Clarification
1. **Personal Free Plan & No IAM Identity Center:**
   - Your personal AWS Free Plan account does **not** support IAM Identity Center (AWS SSO). **This is NOT a blocker for SAM or IAM.** IAM Identity Center is only for multi-account organization SSO; for a single AWS account, standard **IAM Users + Access Keys** (or an IAM role) work natively with `aws configure` and `sam deploy`.
   - **Important Team Risk:** Per Section 3, the team must deploy to **ONE single shared AWS account** in `ap-south-1` (where the `$100` Winter Hacks credits go), NOT split across personal accounts. Make sure you know which AWS account is the designated shared team account before configuring credentials or deploying.
2. **Public Unauthenticated API Abuse Risk:** Because Cognito is intentionally excluded, `POST /voice/alert` (Polly charges) and `POST /telemetry` (Step Functions Standard transitions) are publicly callable.
   - **Mitigation:** Add **HTTP API Gateway stage throttling** (rate/burst limits) in `template.yaml` and set the **$5 AWS Budget alarm** immediately.
3. **Polly & Step Functions IAM Scoping:**
   - `polly:SynthesizeSpeech` requires `Resource: "*"` (AWS Polly does not support resource-level ARNs).
   - `dynamodb:*` should be strictly scoped to the two table ARNs (`FogTelemetryEvents`, `CorridorSegmentState`), and `states:StartExecution` strictly scoped to `FogEscalationStateMachine`.

### D. Current Deployment Blockers
1. `aws` (AWS CLI v2) is not installed locally.
2. `sam` (AWS SAM CLI v1.175.0) is installed at `C:\Program Files\Amazon\AWSSAMCLI\bin\sam.cmd` but missing from current `PATH`.
3. Python 3.11 is missing locally (only Python 3.13 is present); `uv` is only available via `python -m uv`.
4. Shared AWS account (`ap-south-1`) selection, IAM user credentials (non-SSO), and `$5` Budget alarm are not configured yet.
5. Backend Lambda code (`backend/consensus/`, `backend/voice/`, `backend/shared/`) does not exist yet, and handler/env-var names are not locked across Members 1–3.

---

## 8. Confirmed Requirements vs Assumptions vs Decisions Requiring Team Approval

### Confirmed Requirements (Locked by Blueprint)
- Region: `ap-south-1` (Mumbai).
- 6 Core Services: Amplify, API Gateway HTTP API, 4 Python Lambdas, DynamoDB (`FogTelemetryEvents` with `expiresAt` TTL + `CorridorSegmentState`, `PAY_PER_REQUEST`), Step Functions Standard (`FogEscalationStateMachine`), Amazon Polly (`Kajal` / `Aditi`).
- Exact 4 endpoint paths, JSON schemas, DynamoDB keys, and Step Functions payload in Section 4.
- No Docker, no LocalStack, no Cognito.
- Strict folder ownership (`infra/` only) until Day 3 Integration.

### Assumptions (Subject to Verification)
- We will use standard IAM user access keys (not IAM Identity Center) on the shared deployment account.
- Step Functions `UpdateCorridorState` and `LogEscalationMetric` will use direct AWS SDK / Pass / CloudWatch integrations rather than adding extra Lambda functions (keeping total Lambdas at 4).
- Frontend will be deployed as a static Vite SPA on AWS Amplify (`frontend/`).

### Decisions Requiring Team Approval Before Stage 2/3
1. **Exact Lambda Handler Names & `CodeUri` Strategy:** Confirm function names in `backend/consensus/handler.py` and `backend/voice/handler.py`, and choose between `CodeUri: ../backend` vs a `SharedLayer` for `backend/shared/`.
2. **Locked Environment Variable Names:** Agree on exact names (`TELEMETRY_TABLE_NAME`, `CORRIDOR_STATE_TABLE_NAME`, `STATE_MACHINE_ARN`, `MOCK_POLLY`).
3. **Python Runtime (`python3.11` vs `python3.13`):** Confirm whether Member 1 installs Python 3.11 locally or the team targets `python3.13` (`Python 3.11+`).
4. **`CorridorSegmentState` Write Ownership:** Confirm `POST /telemetry` Lambda writes live segment state + `lastExecutionArn` and Step Functions uses conditional/audit-safe updates so async workflows cannot overwrite newer states.
5. **`POST /corridor/{corridorId}/reset` Contract & Reset Strategy:** Lock the JSON response body and confirm querying `CorridorSegmentState` to locate `<geohash>` partitions in `FogTelemetryEvents`.
6. **Shared AWS Account & Amplify Access:** Confirm which AWS account is the single shared team account (`ap-south-1`) and who holds GitHub permissions to link AWS Amplify.

---

## 9. Stage-by-Stage Implementation Plan for Member 1

- **Stage 0 (Current — Audit Only):** Inspect repo, branch, CLI tools, contracts, risks, and write this guide. *Wait for approval.*
- **Stage 1 (Team Alignment & Local Tooling Prep):** Lock handler/env-var/runtime/ownership decisions with Members 2–4; fix `sam` PATH, install AWS CLI v2, and align Python 3.11/3.13 locally (zero AWS spend).
- **Stage 2 (Offline IaC Authoring in `infra/`):** Write `infra/statemachine/fog_escalation.asl.json` and `infra/template.yaml` (HTTP API + CORS + throttling, 2 DynamoDB tables, 4 Lambdas, Step Functions Standard state machine, least-privilege IAM, SAM Outputs). Validate locally with `sam validate`.
- **Stage 3 (Shared AWS Account Setup, Budget Guardrail & First Deploy):** Configure non-SSO IAM credentials for the shared `ap-south-1` account, create the `$5` AWS Budget alarm, run `sam build` and `sam deploy` once M2/M3 handlers are ready, and share live `ApiBaseUrl` with Member 4.
- **Stage 4 (Integration & AWS Console Proof Verification):** Merge to `dev`, run live `curl` / browser tests across all 4 endpoints, verify zero CORS errors, inspect Step Functions green execution graph, DynamoDB items, and CloudWatch JSON logs.
- **Stage 5 (Amplify Hosting & Demo Readiness):** Connect `frontend/` to AWS Amplify with `VITE_API_BASE_URL`, stress-test the 3 demo buttons 5 times consecutively, and lock `main` before Sunday code freeze.

---

## 10. How to Explain Your Contribution to Judges (30-Second Pitch)

> *"I architected and deployed our entire serverless cloud backbone in `ap-south-1` using AWS SAM. Instead of managing servers or EC2 instances, I wired together Amazon API Gateway with CORS and rate throttling, two DynamoDB tables with GeoHash partition keys and automatic TTL expiration, four least-privilege Python Lambdas, Amazon Polly speech synthesis, and an AWS Step Functions Standard state machine (`FogEscalationStateMachine`). Whenever multi-vehicle consensus detects a fog escalation, Step Functions visually orchestrates the state transition in real time—which you can verify directly in the AWS Console alongside our DynamoDB records and CloudWatch logs—while AWS Amplify serves our zero-hardware Driver Audio HUD globally over HTTPS."*
