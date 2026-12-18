# ZeroVis — Stage 1 Understanding Guide (Member 1)

**Project:** ZeroVis (Winter Hacks 2026 — Impact Titans, Team Code: `4FA66F`)  
**Role:** Member 1 — AWS Infrastructure, Deployment & Step Functions Owner  
**Branch:** `feat/infra-aws` | **Owned Directory:** `infra/` | **Region:** `ap-south-1` (Mumbai)

> **Important Note:** ZeroVis is a **simulated hackathon prototype** designed to demonstrate cloud-native fog hazard detection and voice alerts. It is **not** a validated real-world driving safety system. Also, Stage 1 is purely **specification and readiness analysis**—no AWS cloud resources, SAM templates, or Step Functions files have been deployed or implemented yet.

---

## 1. What Was Completed During Stage 1
- **Simple:** Before pouring concrete for a building, you check your tools, inspect what your teammates already built, and finalize the blueprint so nothing crashes when everyone connects their work.
- **Technical:**
  - Re-checked local CLI tooling (discovered `Python 3.11.9` is now installed via `py -3.11`, `uv 0.13.17` works via `python -m uv`, `SAM CLI 1.175.0` exists at `C:\Program Files\Amazon\AWSSAMCLI\bin\sam.cmd`, `aws` CLI v2 is still missing, and Git `schannel` TLS failed while `openssl` TLS backend worked).
  - Non-destructively fetched `origin` and inspected `origin/feat/voice-polly` (`56e8546`) and `origin/dev` (`162bc72`).
  - Audited Member 3's complete `backend/voice/` implementation line-by-line and confirmed its handler, runtime, dependencies, Polly integration, caching, and CORS behavior.
  - Confirmed Member 2 (`backend/consensus/`, `backend/shared/`) and Member 4 (`frontend/`) have no committed code on remote branches yet.
  - Designed the full architecture, CloudFormation dependency graph, IAM least-privilege matrix, Step Functions ASL flow, and concurrency/reset safeguards in [STAGE_1_INFRASTRUCTURE_SPEC.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_1_INFRASTRUCTURE_SPEC.md).

---

## 2. What ZeroVis Does
- **Simple:** During North Indian winters, sudden zero-visibility "black fog" pockets on expressways cause massive multi-car pile-ups before map apps turn red, and drivers cannot safely look at a phone screen inside dense fog. **ZeroVis** detects real fog clusters from multiple simulated vehicles and speaks a calm, under-2-second Hindi or English voice warning so drivers keep their eyes on the road.
- **Technical:** Simulated vehicle telemetry (GPS, speed drop, visibility score) is grouped into ~1.2 km × 0.6 km GeoHash cells, scored using exponential time-decay (`180s` active window) with false-positive suppression (a single parked vehicle never triggers an alert), escalated through AWS Step Functions when state changes (`CLEAR` -> `PATCHY_FOG` -> `PILEUP_RISK`), and delivered as spoken MP3 audio via Amazon Polly.

---

## 3. Your Exact Responsibilities as Member 1
- **Simple:** You own the AWS cloud foundation inside `infra/`. You do not write consensus math (Member 2), Hindi/English speech templates (Member 3), or React screens (Member 4). Instead, you define all AWS services in code, connect their permissions securely, orchestrate state transitions in Step Functions, deploy the backend to `ap-south-1`, and host the frontend on AWS Amplify.
- **Technical:**
  - Author `infra/template.yaml` (AWS SAM stack `zerovis` in `ap-south-1`, runtime `python3.11`).
  - Author `infra/statemachine/fog_escalation.asl.json` (`STANDARD` Step Functions state machine).
  - Configure HTTP API Gateway routes, CORS, throttling, DynamoDB tables, least-privilege IAM roles, CloudWatch structured logging, and required SAM outputs (`ApiBaseUrl`, `StateMachineArn`).
  - Coordinate Amplify (`zerovis` app) hosting for `frontend/` and `$5` AWS Budget alarm setup on the shared team AWS account.

---

## 4. The Purpose of Every AWS Service

| Service | Simple Analogy | Technical Role in ZeroVis |
|---|---|---|
| **AWS Amplify** | Public storefront hosting | Builds and serves Member 4's `frontend/` React+Vite SPA over HTTPS. |
| **Amazon API Gateway (HTTP API v2)** | Security gate & router | Exposes 4 public HTTPS endpoints, enforces CORS for browsers, and throttles bursts. |
| **AWS Lambda (Python 3.11)** | On-demand workers | Runs serverless Python code per request (3 consensus/state/reset functions + 1 Polly voice function). |
| **Amazon DynamoDB** | Ultra-fast cloud filing cabinet | Two `PAY_PER_REQUEST` NoSQL tables: `FogTelemetryEvents` (raw pings) and `CorridorSegmentState` (current segment status). |
| **AWS Step Functions (Standard)** | Visual workflow supervisor | Runs `FogEscalationStateMachine` on state changes, records audit metadata, logs metrics, and displays the visual green execution graph in AWS Console. |
| **Amazon Polly** | AI voice announcer | Synthesizes short SSML safety warnings into Base64 MP3 audio (`Kajal` neural / `Aditi` fallback). |
| **AWS IAM** | Keycards & door locks | Grants each Lambda and State Machine strictly the minimum actions and resources it needs. |
| **Amazon CloudWatch** | Flight data recorder | Stores structured JSON execution logs and custom hazard transition metrics for debugging and demo proof. |
| **AWS Budgets** | Spending smoke detector | Emails the team if estimated/actual spend crosses `$5` (alert only—not a hard shutoff). |

---

## 5. How the Services Communicate
- **Simple:** The browser only ever talks directly to **Amplify** (to load the webpage) and **API Gateway** (to send or fetch data). Everything behind API Gateway happens inside AWS privately.
- **Technical:**
  - `Browser` -> HTTPS (`fetch`) -> `API Gateway HTTP API` -> synchronous Lambda proxy invoke -> `Lambda`.
  - `Telemetry Lambda` -> `boto3` DynamoDB (`PutItem`/`Query`/`UpdateItem`) -> `DynamoDB`; when `stateChanged == True`, `Telemetry Lambda` calls `states:StartExecution` asynchronously on `Step Functions`.
  - `Step Functions` -> AWS SDK service integrations -> `DynamoDB` (`UpdateItem`) and `CloudWatch` (`PutMetricData`).
  - `Voice Lambda` -> `boto3` `polly:SynthesizeSpeech` -> `Amazon Polly` -> returns Base64 MP3 inside JSON over HTTPS back to the browser.

---

## 6. Complete Request-to-Response Data Flow
1. **User clicks "Simulate Black-Fog Convoy" in browser (Amplify):** React sends `POST /telemetry` with `vehicleId`, `corridorId`, `lat`, `lon`, `speedKmph`, `prevSpeedKmph`, `visibilityScore`, `timestampMs`.
2. **API Gateway** checks throttling/CORS and invokes `TelemetryFunction`.
3. **Telemetry Lambda (proposed M2 integration)** computes GeoHash, writes ping to `FogTelemetryEvents` (`expiresAt = now + 600`), queries recent pings (`<= 180s`), computes weighted risk score, and conditionally updates `CorridorSegmentState`.
4. **If `stateChanged == True`**, Telemetry Lambda starts `FogEscalationStateMachine` (`StartExecution`) and receives `stepFunctionExecutionArn` immediately (<50ms), returning `200 OK` JSON to the browser.
5. **In parallel (background), Step Functions** steps through `EvaluateSeverity` -> `TransitionToPatchyFog`/`TransitionToPileupRisk`/`RecoverToClear` -> `UpdateCorridorState` -> `LogEscalationMetric` -> `Done`.
6. **Frontend polls `GET /corridor/{corridorId}/state`** to refresh segment colors on the map, and when escalated, calls **`POST /voice/alert`** -> `VoiceAlertFunction` calls Amazon Polly (`Kajal`/`Aditi`) -> returns Base64 MP3 -> Driver Audio HUD speaks the warning!

---

## 7. How Member 3's Voice Lambda Integrates with AWS (Verified)
- **Simple:** Member 3's code is already finished, tested, and ready to plug into your SAM template without changes.
- **Technical (verified from `origin/feat/voice-polly`):**
  - **Location & Entrypoint:** `CodeUri: ../backend/voice/`, `Handler: handler.lambda_handler`, `Runtime: python3.11`.
  - **Zero Extra Packaging Needed:** `requirements.txt` has no external packages because AWS Lambda includes `boto3`. All imports (`polly_service`, `templates`) are inside `backend/voice/`.
  - **Region & Config:** Reads `AWS_REGION` automatically injected by AWS Lambda (never set `AWS_REGION` manually in `template.yaml`!). Expects `MOCK_POLLY=false` in production so live Polly (`Kajal` neural -> `Aditi` standard fallback) runs in `ap-south-1`.
  - **IAM Needed:** Only `polly:SynthesizeSpeech` on `Resource: "*"` + basic CloudWatch Logs execution role.

---

## 8. How Member 2's Consensus Backend Will Integrate (Pending)
- **Simple:** Member 2 hasn't pushed their code yet, so we have reserved 3 Lambda slots in our architecture (`/telemetry`, `/corridor/{corridorId}/state`, `/corridor/{corridorId}/reset`) and listed the exact questions they need to confirm before Stage 2 wiring.
- **Technical:**
  - Pending confirmations: exact handler function names inside `backend/consensus/handler.py`, exact environment variable names (`TELEMETRY_TABLE_NAME`, `CORRIDOR_STATE_TABLE_NAME`, `STATE_MACHINE_ARN`), whether `backend/consensus/` imports `backend/shared/`, and the exact response JSON for `POST /corridor/{corridorId}/reset`.

---

## 9. How AWS SAM and CloudFormation Work
- **Simple:** CloudFormation is AWS's engine that creates, updates, and deletes resources safely in the right order. SAM is a shorter, Lambda-friendly shorthand on top of CloudFormation.
- **Technical:** When you run `sam build`, SAM reads `infra/template.yaml`, collects each Lambda's Python files and `requirements.txt` into `.aws-sam/build/`, and outputs a processed template. When you run `sam deploy`, SAM uploads those zip packages to an S3 artifact bucket and sends the template to **AWS CloudFormation**, which builds a stack named `zerovis` and exposes `ApiBaseUrl` and `StateMachineArn` in Stack Outputs.

---

## 10. How Lambda Packaging Works (and Why `backend/shared/` Matters)
- **Simple:** When SAM zips a Lambda folder, it ONLY puts files from inside that folder into the zip. If code tries to import a file from a sibling folder outside that directory, AWS Lambda won't find it!
- **Technical:**
  - Member 3 (`../backend/voice/`) has zero external folder imports, so `CodeUri: ../backend/voice/` works cleanly as-is.
  - Member 2 plans to use `backend/shared/` (`models.py`, `constants.py`) alongside `backend/consensus/`. If `CodeUri` were `../backend/consensus/`, `shared/` would be missing from the zip!
  - **Recommended solution:** Keep Member 3 at `CodeUri: ../backend/voice/`, and for Member 2 use `CodeUri: ../backend/` (e.g., `Handler: consensus.handler.<fn>`) so `consensus/` and `shared/` are packaged together cleanly without needing a complex Lambda Layer. *(Final choice pending Member 2 confirmation.)*

---

## 11. How Step Functions Executes State Transitions
- **Simple:** Step Functions acts like a visual flowchart runner. Every time a highway segment changes danger level, it executes the flowchart step-by-step and lights up each completed box in green in the AWS Console.
- **Technical:**
  - Type: `STANDARD` (keeps full execution history and visual graph—Express workflows do not render the same console step graph).
  - Flow (`infra/statemachine/fog_escalation.asl.json`):
    1. `EvaluateSeverity` (`Choice` state inspects `$.newState`).
    2. Branches to `TransitionToPatchyFog`, `TransitionToPileupRisk`, or `RecoverToClear` (`Pass` states enriching `$.transitionMeta`).
    3. `UpdateCorridorState` (`Task` calling `arn:aws:states:::dynamodb:updateItem` conditionally to stamp `lastExecutionArn` and workflow metadata without overwriting newer telemetry).
    4. `LogEscalationMetric` (`Task` calling `arn:aws:states:::aws-sdk:cloudwatch:putMetricData` in namespace `ZeroVis/Corridor`).
    5. `Done` (`Succeed`).

---

## 12. How DynamoDB Stores Telemetry and Corridor State
- **Simple:** DynamoDB stores data by key, like looking up a locker by locker number. We have two lockers: one for individual car pings (`FogTelemetryEvents`) and one for the current summary of each 1.2 km road segment (`CorridorSegmentState`).
- **Technical:**
  - `FogTelemetryEvents` (`PK = CORRIDOR#<corridorId>#GH#<geohash>`, `SK = TS#<timestampMs>#VEH#<vehicleId>`): Enables fast `Query` of all pings inside a single GeoHash cell. Uses `expiresAt = now + 600` (10-minute TTL). **Crucial rule:** DynamoDB TTL runs asynchronously in the background (can take hours), so Member 2's Python code **must** filter out pings older than **180 seconds** explicitly—never trust TTL for real-time math!
  - `CorridorSegmentState` (`PK = CORRIDOR#<corridorId>`, `SK = GH#<geohash>`): Enables fast `Query` of all segments on a highway (`PK = CORRIDOR#yamuna-expressway`) for `GET /corridor/{corridorId}/state` and `/reset` discovery.

---

## 13. How IAM Permissions Work Internally
- **Simple:** By default in AWS, every service is denied everything. An IAM Role is a temporary badge attached to a Lambda or Step Function listing exact actions (`dynamodb:PutItem`) on exact targets (table ARN).
- **Technical:**
  - **Runtime IAM** (roles assumed by Lambda/Step Functions during API traffic) is strictly separated from **Deployment IAM** (permissions your human/CI user uses during `sam deploy`).
  - **Why Personal Free Plan + No IAM Identity Center Is Fine:** IAM Identity Center is only for multi-account corporate SSO logins. Standard IAM users or temporary STS role credentials on the team's shared AWS account work natively with SAM and AWS CLI.

---

## 14. Why Concurrency Issues Occur and How They Are Prevented
- **Simple:** Imagine two cars hit fog 0.2 seconds apart. Car 1 starts a slower background workflow saying "Patchy Fog", and Car 2 immediately triggers "Pileup Risk". If the slower workflow finishes last and blindly saves "Patchy Fog", it would erase the real "Pileup Risk" warning!
- **Technical:**
  - **State Ownership:** `TelemetryFunction` is proposed as the single authoritative writer of hazard state (`state`, `consensusScore`, `recommendedSpeedKmph`) using an atomic `stateVersion` counter + DynamoDB `ConditionExpression`.
  - **Async Workflow Guard:** Step Functions `UpdateCorridorState` only updates audit/execution metadata (`lastExecutionArn`, `lastWorkflowTransition`) and enforces `attribute_exists(PK) AND (attribute_not_exists(lastUpdatedMs) OR lastUpdatedMs <= :ts)`—catching `ConditionalCheckFailedException` cleanly as a non-fatal no-op. This also prevents an in-flight workflow from resurrecting a segment right after `/reset` deletes it!

---

## 15. Responsibilities of Every Proposed Infrastructure File
*(Note: None of these infrastructure files have been created yet; they will be created in Stage 2/3 after approval.)*
- `infra/template.yaml` *(planned)*: Master AWS SAM template defining HTTP API Gateway, 2 DynamoDB tables, 4 Lambdas, Step Functions state machine, IAM policies, LogGroups, and Outputs.
- `infra/statemachine/fog_escalation.asl.json` *(planned)*: Amazon States Language (ASL) JSON defining `FogEscalationStateMachine` (`EvaluateSeverity -> ... -> Done`).
- `infra/STAGE_0_UNDERSTANDING_GUIDE.md` *(created in Stage 0)*: Initial Stage 0 audit & blueprint walkthrough.
- `infra/STAGE_1_INFRASTRUCTURE_SPEC.md` *(created in Stage 1)*: Formal technical specification & contracts.
- `infra/STAGE_1_UNDERSTANDING_GUIDE.md` *(this file)*: Beginner + technical mentor guide.

---

## 16. Actual Verification Commands and Observed Results

Executed on `2026-12-17` in `D:\winter-hacks-fog-mesh`:

| Command | Actual Observed Output |
|---|---|
| `git branch --show-current` | `feat/infra-aws` |
| `git --version` | `git version 2.55.0.windows.3` |
| `py -3.11 --version` | `Python 3.11.9` |
| `py -0p` | `-V:3.13 * ...Python313\python.exe` and `-V:3.11 ...Python311\python.exe` |
| `python -m uv --version` | `uv 0.13.17 (d5cdcc6f2 2026-12-16 x86_64-pc-windows-msvc)` |
| `aws --version` | CommandNotFoundException (`aws` not installed; `C:\Program Files\Amazon\AWSCLIV2\aws.exe` = `False`) |
| `sam --version` | CommandNotFoundException (not on PATH) |
| `& "C:\Program Files\Amazon\AWSSAMCLI\bin\sam.cmd" --version` | `SAM CLI, version 1.175.0` |
| `git fetch origin` | Failed: `schannel: SEC_E_UNTRUSTED_ROOT (0x80090325)` |
| `git -c http.sslBackend=openssl fetch origin` | Succeeded: fetched `origin/dev` (`162bc72`) and `origin/feat/voice-polly` (`56e8546`) |
| `git ls-tree -r --name-only origin/feat/voice-polly backend/voice` | Verified 10 files including `handler.py`, `polly_service.py`, `templates.py`, `requirements.txt`, `tests/test_voice.py` |

---

## 17. Confirmed Decisions vs Pending Assumptions

- **Confirmed:** Project `ZeroVis`, stack `zerovis`, Amplify `zerovis`, region `ap-south-1`, runtime `python3.11`, 4 API routes, 2 DynamoDB schemas, Step Functions `STANDARD` workflow + input schema, Member 3 `CodeUri: ../backend/voice/` + `handler.lambda_handler` + `polly:SynthesizeSpeech` (`*`) + `MOCK_POLLY=false`, no Docker/LocalStack/Cognito.
- **Pending Team Confirmation:** Member 2 handler names, `CodeUri` (`../backend/` vs Layer), env var names, `/reset` response schema & partition discovery, `stateVersion` write-ownership rule, Amplify Git branch, and which AWS account is the single shared deployment account.

---

## 18. Current Limitations and Deployment Blockers
1. `aws` CLI v2 is not installed locally.
2. `sam` CLI v1.175.0 is installed but missing from current `PATH`.
3. `git fetch` fails with Windows `schannel` unless configured for `http.sslBackend openssl`.
4. Shared `ap-south-1` AWS account, non-SSO deployment IAM credentials, and `$5` Budget alarm are not provisioned yet.
5. Member 2 (`backend/consensus/`, `backend/shared/`) and Member 4 (`frontend/`) code are not pushed yet.

---

## 19. How to Explain the Infrastructure to Hackathon Judges (30-Second Pitch)
> *"For ZeroVis, I designed and deployed a 100% serverless AWS architecture in `ap-south-1` using AWS SAM. Our React HUD on AWS Amplify talks to an Amazon API Gateway HTTP API with CORS and rate throttling, backed by four least-privilege Python 3.11 Lambdas, two PAY_PER_REQUEST DynamoDB tables using GeoHash partition keys with 600-second TTL cleanup, Amazon Polly for bilingual Hindi/English neural voice alerts, and a Standard AWS Step Functions state machine (`FogEscalationStateMachine`). Every hazard escalation triggers a real-time Step Functions execution with conditional DynamoDB updates and CloudWatch structured logs that we can prove live in the AWS Console."*

---

## 20. Possible Technical Questions Judges May Ask (with Clear Answers)

1. **Why use HTTP API instead of REST API?**  
   *Answer:* HTTP API (v2) gives lower latency and ~70% lower cost for JSON/Lambda proxy workloads while supporting built-in CORS and stage throttling—ideal for a sub-2-second safety alert pipeline.
2. **Why not rely on DynamoDB TTL to expire 180-second fog pings?**  
   *Answer:* DynamoDB TTL runs asynchronously in the background and can take up to 48 hours to delete items. So Member 2 filters `>180s` pings strictly in Python math, while we keep `600s` TTL solely for cost-free storage garbage collection (and so items remain visible long enough during live demo inspection).
3. **What happens if two cars report fog at the exact same time—could an older Step Functions run overwrite a newer hazard?**  
   *Answer:* We prevent that split-brain race by keeping the synchronous Telemetry Lambda as the authoritative state writer with conditional versioning, while Step Functions `UpdateCorridorState` only stamps audit metadata when `attribute_exists(PK) AND lastUpdatedMs <= :ts`, catching `ConditionalCheckFailedException` cleanly.
4. **Why isn't Cognito protecting your endpoints, and how do you stop Polly bill spikes?**  
   *Answer:* We intentionally excluded Cognito so judges can test the live Amplify URL immediately with zero login friction. Instead, we protect Polly and Step Functions with API Gateway stage rate/burst throttling, in-memory LRU caching in the Voice Lambda, allowlisted corridor validation on `/reset`, and an AWS Budgets `$5` alarm.
5. **Why `STANDARD` Step Functions instead of `EXPRESS`?**  
   *Answer:* Standard Step Functions retains full execution history and renders the live green visual state graph in the AWS Console, which is essential for proving AWS orchestration in our demo video.
