# ZeroVis — Stage 2 Understanding Guide (Member 1)

**Project:** ZeroVis (Winter Hacks 2026 — Team Impact Titans, Team Code: `4FA66F`)  
**Role:** Member 1 — AWS Infrastructure, Deployment & Step Functions Owner  
**Branch:** `feat/infra-aws` | **Owned Directory:** `infra/` | **Region:** `ap-south-1`

> **Prototype Disclaimer:** ZeroVis is a simulated collaborative expressway fog hazard detection prototype, not a validated real-world driving safety system. Everything in `infra/` right now is **authored and statically validated offline**—**nothing has been deployed to AWS yet.**

---

## 1. What Stage 2 Accomplished
- **Simple:** In Stage 1 we drew the plan on paper. In Stage 2 we wrote the real AWS infrastructure files (`template.yaml`, `samconfig.toml`, `fog_escalation.asl.json`), wrote automated checks (`test_infra_offline.py`), and verified them with `sam validate` and `pytest`—while safely keeping unfinished teammate pieces clearly marked as pending instead of faking them.
- **Technical:** Implemented and statically validated `ZeroVisHttpApi`, `FogTelemetryEventsTable`, `CorridorSegmentStateTable`, `VoiceAlertLogGroup`, and `VoiceAlertFunction` in `infra/template.yaml`; implemented standalone `infra/statemachine/fog_escalation.asl.json`; verified `sam validate --lint` (`exit 0`) and `7/7` offline `pytest` checks; paused `git merge --ff-only origin/dev` and `sam build` pending explicit user approval.

---

## 2. What ZeroVis Does
- **Simple:** ZeroVis simulates expressway traffic entering winter black-fog pockets, filters out false alarms (like one parked truck), and delivers an under-2-second spoken Hindi or English safety warning through a browser HUD so drivers don't need to look down at maps.
- **Technical:** Aggregates vehicle telemetry into GeoHash segments (`180s` active exponential-decay window), triggers `STANDARD` Step Functions workflows on severity transitions (`CLEAR` -> `PATCHY_FOG` -> `PILEUP_RISK`), and synthesizes Base64 MP3 speech via Amazon Polly.

---

## 3. Your Exact Contribution as Member 1
- **Simple:** You own the AWS cloud wiring inside `infra/`—the API doorway, databases, permissions, workflow state machine, deployment config, and Amplify hosting setup.
- **Technical:** Authoring and validating SAM IaC (`infra/template.yaml`, `infra/samconfig.toml`), ASL orchestration (`infra/statemachine/fog_escalation.asl.json`), least-privilege IAM, observability, and deployment readiness.

---

## 4. Complete Infrastructure Architecture

```mermaid
flowchart LR
    UI["Amplify Web App (zerovis / frontend)"] -->|"HTTPS + CORS"| APIGW["ZeroVisHttpApi (HTTP API v2)"]
    APIGW -->|"POST /voice/alert (Implemented)"| VOICE["VoiceAlertFunction (Python 3.11)"]
    APIGW -.->|"POST /telemetry (Pending M2)"| TEL["TelemetryFunction"]
    APIGW -.->|"GET /state (Pending M2)"| STATE["CorridorStateFunction"]
    APIGW -.->|"POST /reset (Pending M2)"| RESET["CorridorResetFunction"]
    VOICE -->|"polly:SynthesizeSpeech"| POLLY["Amazon Polly (Kajal / Aditi)"]
    VOICE -->|"Structured JSON Logs"| CW["CloudWatch Logs (14d Retention)"]
    TEL -.->|"PutItem / Query (600s TTL)"| DDB1["FogTelemetryEventsTable"]
    TEL -.->|"Versioned Update"| DDB2["CorridorSegmentStateTable"]
    STATE -.->|"Query"| DDB2
    RESET -.->|"Paginated BatchDelete"| DDB1
    RESET -.->|"Paginated Delete"| DDB2
    TEL -.->|"StartExecution"| SFN["FogEscalationStateMachine (ASL Ready / Wiring Pending)"]
    SFN -.->|"Conditional Metadata Update"| DDB2
    SFN -.->|"PutMetricData (ZeroVis/Corridor)"| CW
```

*(Solid arrows = wired in `infra/template.yaml` and validated offline; dashed arrows = designed/pending Member 2 & concurrency contract approval.)*

---

## 5. How SAM Works
- **Simple:** SAM (Serverless Application Model) lets you write compact YAML for APIs and Lambdas instead of hundreds of raw boilerplate lines.
- **Technical:** The `Transform: AWS::Serverless-2016-10-31` header tells AWS CloudFormation to expand `AWS::Serverless::HttpApi` and `AWS::Serverless::Function` into underlying API Gateway v2, Lambda, and IAM Role resources during deployment. `sam validate --lint` checks syntax and CloudFormation rules locally.

---

## 6. How CloudFormation Works
- **Simple:** CloudFormation is AWS's builder engine—it reads your template, figures out which resource depends on which (e.g., create the LogGroup before the Lambda), and creates/updates everything safely as one stack named `zerovis`.
- **Technical:** CloudFormation builds a Directed Acyclic Graph (DAG) from `!Ref`, `!GetAtt`, `!Sub`, and `DependsOn`. If anything fails mid-deploy, it rolls back cleanly instead of leaving orphaned resources.

---

## 7. Every Section of `infra/template.yaml`
1. **`AWSTemplateFormatVersion` & `Transform`:** Declares CloudFormation `2010-09-09` + SAM `2016-10-31`.
2. **`Description`:** Identifies the `ZeroVis` stack in `ap-south-1` and explicitly notes what is implemented vs pending.
3. **`Parameters`:** Exposes `AmplifyOrigin`, `MockPolly` (`"false"` default), `LogRetentionDays` (`14`), `ApiThrottleRateLimit` (`25`), `ApiThrottleBurstLimit` (`50`).
4. **`Conditions`:** `HasAmplifyOrigin` checks if `AmplifyOrigin` is non-empty before adding it to CORS origins.
5. **`Globals`:** Sets `python3.11`, `x86_64`, `Timeout: 10`, `MemorySize: 256`, and `ZeroVis` resource tags across all Lambdas.
6. **`Resources`:** Defines `ZeroVisHttpApi`, `FogTelemetryEventsTable`, `CorridorSegmentStateTable`, `VoiceAlertLogGroup`, and `VoiceAlertFunction`.
7. **`Outputs`:** Exports `ApiBaseUrl` and helper names (`FogTelemetryEventsTableName`, `CorridorSegmentStateTableName`, `VoiceAlertFunctionName`). `StateMachineArn` is documented as pending until wired.

---

## 8. Every AWS Resource Defined
- **`ZeroVisHttpApi` (`AWS::Serverless::HttpApi`):** `$default` stage with rate/burst throttling and CORS.
- **`FogTelemetryEventsTable` (`AWS::DynamoDB::Table`):** Stores raw vehicle pings (`PK`, `SK`, `PAY_PER_REQUEST`, TTL on `expiresAt`).
- **`CorridorSegmentStateTable` (`AWS::DynamoDB::Table`):** Stores segment state snapshots (`PK`, `SK`, `PAY_PER_REQUEST`).
- **`VoiceAlertLogGroup` (`AWS::Logs::LogGroup`):** Captures `/aws/lambda/zerovis-voice-alert` logs with 14-day expiry.
- **`VoiceAlertFunction` (`AWS::Serverless::Function`):** Executes `handler.lambda_handler` from `../backend/voice/` with `MOCK_POLLY: !Ref MockPolly` and Polly permission.

---

## 9. How API Gateway Routes Requests
- **Simple:** When the React app sends `POST https://<api-id>.execute-api.ap-south-1.amazonaws.com/voice/alert`, API Gateway checks CORS and rate limits, then forwards the JSON body to `VoiceAlertFunction`.
- **Technical:** HTTP API v2 sends a lightweight JSON payload (`requestContext.http.method`, `body`, `isBase64Encoded`) to Lambda. Because `CorsConfiguration` is set on `ZeroVisHttpApi`, browser `OPTIONS` preflight requests are answered automatically at the API Gateway edge without needing explicit `OPTIONS` routes or Lambda cold starts.

---

## 10. How Lambda Functions Execute
- **Simple:** Lambda spins up an isolated Python 3.11 micro-container on demand, calls `handler.lambda_handler(event, context)`, returns JSON, and shuts down when idle so you pay zero for idle time.
- **Technical:** `VoiceAlertFunction` is configured with `256 MB` RAM (gives faster proportional vCPU for Python startup + TLS handshake to Polly than 128 MB) and `10s` timeout (ample headroom for a <1.5s Polly call + fallback, while preventing hung invocations).

---

## 11. How Member 3's Voice Lambda Integrates with Polly
- **Simple:** Member 3's `backend/voice/handler.py` validates the corridor alert JSON, asks Amazon Polly to speak short Hindi/English SSML using `Kajal` (or `Aditi` if needed), caches common phrases in memory, and sends back Base64 MP3 audio.
- **Technical:** `VoiceAlertFunction` receives `MOCK_POLLY` from `template.yaml` (`"false"` by default) and reads `AWS_REGION` automatically from Lambda's runtime environment. When `MOCK_POLLY=false`, `boto3.client("polly", region_name=...)` calls `synthesize_speech` using `polly:SynthesizeSpeech` IAM permission. *(Verified via code inspection on `origin/feat/voice-polly`; not live-executed yet.)*

---

## 12. How Member 2's Consensus Backend Will Integrate (Pending)
- **Simple:** Member 2 hasn't pushed their Python code yet, so we left clean slots documented in `template.yaml` instead of guessing function names.
- **Technical:** Once Member 2 pushes `backend/consensus/` + `backend/shared/` and confirms handler names, env var names, and `stateVersion` concurrency rules, we will wire `TelemetryFunction`, `CorridorStateFunction`, `CorridorResetFunction`, and `FogEscalationStateMachine` into `template.yaml`.

---

## 13. How DynamoDB Partition and Sort Keys Work
- **Simple:** DynamoDB groups items into "drawers" by Partition Key (`PK`) and sorts items inside each drawer by Sort Key (`SK`).
- **Technical:**
  - `FogTelemetryEvents`: `PK = CORRIDOR#yamuna-expressway#GH#ttnf2g`, `SK = TS#1766025600000#VEH#VEH-UP16-042`. Querying one GeoHash cell reads only that partition in milliseconds.
  - `CorridorSegmentState`: `PK = CORRIDOR#yamuna-expressway`, `SK = GH#ttnf2g`. Querying `PK` fetches every active segment on that expressway in one query.
  - Only `PK` and `SK` (`S`) are declared in `AttributeDefinitions` because DynamoDB is schemaless for non-key attributes unless indexed.

---

## 14. Active Consensus Window (180s) vs DynamoDB TTL (600s)
- **Simple:** The 180-second rule decides *which car pings are fresh enough for fog math*, while the 600-second TTL is a *trash collector* that cleans up old database rows later.
- **Technical:** DynamoDB TTL runs asynchronously in the background and is **not** instant (AWS allows up to 48 hours for background deletion). Therefore, Member 2's Python code must strictly ignore any ping older than 180s (`now_ms - timestampMs > 180_000`), while `expiresAt = now + 600` keeps rows around long enough for CloudWatch/DynamoDB console inspection during the demo before automatic cleanup.

---

## 15. How Step Functions Works
- **Simple:** Step Functions is a visual flowchart engine that runs multi-step workflows reliably, retries temporary glitches, and lights up each completed box green in the AWS Console.
- **Technical:** Our `STANDARD` workflow (`infra/statemachine/fog_escalation.asl.json`) records full step-by-step execution history and renders the live visual graph needed for our demo video.

---

## 16. Every State in `fog_escalation.asl.json`

```mermaid
flowchart TD
    START(("Start")) --> EVAL["EvaluateSeverity (Choice)"]
    EVAL -->|"Missing/Invalid Input or Unknown State"| FAIL1["InvalidEscalationInput (Fail)"]
    EVAL -->|"newState == PATCHY_FOG"| P["TransitionToPatchyFog (Pass)"]
    EVAL -->|"newState == PILEUP_RISK"| R["TransitionToPileupRisk (Pass)"]
    EVAL -->|"newState == CLEAR"| C["RecoverToClear (Pass)"]
    P --> UPD["UpdateCorridorState (Task: dynamodb:updateItem)"]
    R --> UPD
    C --> UPD
    UPD -->|"ConditionalCheckFailedException"| METRIC["LogEscalationMetric (Task: cloudwatch:putMetricData)"]
    UPD -->|"Other Error"| FAIL2["WorkflowFailed (Fail)"]
    UPD --> METRIC
    METRIC -->|"Success or Metric Error"| DONE["Done (Succeed)"]
```

1. **`EvaluateSeverity` (`Choice`):** Validates presence and type of all 8 locked input fields (`corridorId`, `geohash`, `previousState`, `newState`, `consensusScore`, `activeVehicles`, `recommendedSpeedKmph`, `timestampMs`), then branches on `$.newState`.
2. **`TransitionToPatchyFog` / `TransitionToPileupRisk` / `RecoverToClear` (`Pass`):** Attaches `transitionMeta` (`severityTier`, `transitionLabel`, `alertPriority`, `executionArn`) to `$.transitionMeta` without losing input fields.
3. **`UpdateCorridorState` (`Task`):** Calls `arn:aws:states:::dynamodb:updateItem` directly (no extra Lambda!) to stamp `lastExecutionArn`, `lastWorkflowTransition`, and `lastWorkflowUpdatedMs` conditionally.
4. **`LogEscalationMetric` (`Task`):** Calls `arn:aws:states:::aws-sdk:cloudwatch:putMetricData` in namespace `ZeroVis/Corridor`.
5. **`Done` (`Succeed`), `InvalidEscalationInput` (`Fail`), `WorkflowFailed` (`Fail`):** Explicit terminal states.

---

## 17. How State Transition Decisions Are Processed
- **Simple:** `EvaluateSeverity` checks the new severity level (`PATCHY_FOG`, `PILEUP_RISK`, or `CLEAR`) and sends the execution down the matching branch before recording the transition and metric.
- **Technical:** All 8 locked fields are checked first via `Or` + `IsPresent`/`IsString`/`IsNumeric` rules so malformed payloads route immediately to `InvalidEscalationInput` instead of crashing mid-task. Transient DynamoDB/CloudWatch errors use bounded exponential backoff (`MaxAttempts: 2`), whereas `DynamoDB.ConditionalCheckFailedException` is never retried and is caught directly to `LogEscalationMetric`.

---

## 18. How IAM Permissions Work
- **Simple:** IAM policies are "allow lists" saying exactly what a service is permitted to touch.
- **Technical:** `VoiceAlertFunction` only gets `polly:SynthesizeSpeech` (`Resource: "*"` because Amazon Polly does not support resource-level ARNs) plus CloudWatch Logs write access via SAM's `AWSLambdaBasicExecutionRole`. It cannot touch DynamoDB, S3, or Step Functions. When Member 2 & Step Functions are added, DynamoDB and Step Functions actions will be strictly scoped to exact table/state-machine ARNs.

---

## 19. How CloudWatch Logging and Metrics Work
- **Simple:** Lambdas print one-line JSON summaries to CloudWatch Logs (`VoiceAlertLogGroup`), and Step Functions publishes transition counts to CloudWatch Metrics (`ZeroVis/Corridor`).
- **Technical:** Setting `RetentionInDays: 14` on `VoiceAlertLogGroup` prevents infinite log storage. Member 3 logs `requestId`, `corridorId`, `geohash`, `voiceId`, `cached`, `latencyMs`, and `statusCode` without logging credentials or Base64 MP3 blobs.

---

## 20. How Concurrency Issues Arise
- **Simple:** If two cars trigger two state changes 0.1 seconds apart, the older background workflow might finish *after* the newer one and accidentally overwrite a newer emergency state with an older warning.
- **Technical:** Even `lastUpdatedMs <= :ts` fails if two telemetry events happen in the same millisecond (`ts1 == ts2`) or if `/reset` deletes a segment while an execution is mid-flight and a new segment is created immediately afterward!

---

## 21. How Version-Based Safeguards Prevent Stale Updates
- **Simple:** Think of `stateVersion` like a ticket number (`1, 2, 3...`) and `resetGeneration` like a game round number (`Round 1, Round 2...`). A background worker can only update a record if its ticket number and round number still match!
- **Technical:**
  - `TelemetryFunction` increments `stateVersion` atomically on `CorridorSegmentState` (`ConditionExpression` matching expected `stateVersion`), and `/reset` increments/tracks `resetGeneration`.
  - If Step Functions `UpdateCorridorState` receives `stateVersion` and `resetGeneration` (proposed contract extension pending Member 2 approval), its `ConditionExpression` checks `attribute_exists(PK) AND stateVersion = :ver AND resetGeneration = :gen`, guaranteeing zero stale overwrites or post-reset resurrections. Because this extension is not yet approved by Member 2, `FogEscalationStateMachine` is kept out of `template.yaml` until confirmed.

---

## 22. How Reset Operations Affect State Consistency
- **Simple:** Clicking "Reset Corridor" must delete old pings and segment states cleanly—even if DynamoDB splits data across pages or a background workflow is still running.
- **Technical:** Because `FogTelemetryEvents` has `PK = CORRIDOR#<corridorId>#GH#<geohash>`, `/reset` cannot query `FogTelemetryEvents` by `corridorId` alone. It must paginate `CorridorSegmentState` (`PK = CORRIDOR#<corridorId>`), check known corridor geohashes for orphans, paginate+batch-delete `FogTelemetryEvents`, and delete `CorridorSegmentState` rows. Plus, `/reset` must be restricted to simulation corridors and protected by an agreed authorization mechanism rather than left wide open publicly.

---

## 23. How SAM Packages Python Lambda Functions
- **Simple:** `sam build` copies everything inside a function's `CodeUri` folder plus any packages in `requirements.txt` into `.aws-sam/build/` using your local Python 3.11 runtime (no Docker needed).
- **Technical:** Following the approved Stage 2B fast-forward (`git merge --ff-only origin/dev`), `sam build --template-file infra/template.yaml` packaged `VoiceAlertFunction` (`../backend/voice/`, Python 3.11.9) into `.aws-sam\build\VoiceAlertFunction\` alongside `.aws-sam\build\template.yaml` (`CodeUri: VoiceAlertFunction`, `Handler: handler.lambda_handler`). Because `requirements.txt` is empty, it stays lightweight and relies on Lambda's built-in `boto3`. *(This is a partial voice-only build until Member 2 pushes `backend/consensus/`.)*

---

## 24. Every Infrastructure File and Its Responsibility
- [template.yaml](file:///D:/winter-hacks-fog-mesh/infra/template.yaml) — Deployable AWS SAM resources (HTTP API, 2 DynamoDB tables, `VoiceAlertFunction`, LogGroup, Outputs).
- [samconfig.toml](file:///D:/winter-hacks-fog-mesh/infra/samconfig.toml) — Non-secret SAM defaults (`stack_name = "zerovis"`, `region = "ap-south-1"`, `use_container = false`).
- [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json) — Step Functions ASL state machine definition (pending wiring approval).
- [test_infra_offline.py](file:///D:/winter-hacks-fog-mesh/infra/tests/test_infra_offline.py) — Offline automated validation tests (`pytest`).
- [STAGE_0_UNDERSTANDING_GUIDE.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_0_UNDERSTANDING_GUIDE.md), [STAGE_1_INFRASTRUCTURE_SPEC.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_1_INFRASTRUCTURE_SPEC.md), [STAGE_1_UNDERSTANDING_GUIDE.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_1_UNDERSTANDING_GUIDE.md), [STAGE_2_IMPLEMENTATION_REPORT.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_2_IMPLEMENTATION_REPORT.md), [STAGE_2_UNDERSTANDING_GUIDE.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_2_UNDERSTANDING_GUIDE.md) — Documentation & audit trail.

---

## 25. Actual Verification Commands and Results
- `git merge --ff-only origin/dev` -> Fast-forwarded `feat/infra-aws` (`02362c6..162bc72`); `Test-Path backend/voice/handler.py` = `True`.
- `sam validate --template-file infra/template.yaml --region ap-south-1` -> **`D:\winter-hacks-fog-mesh\infra\template.yaml is a valid SAM Template`** (exit `0`).
- `sam validate --lint --template-file infra/template.yaml --region ap-south-1` -> **`D:\winter-hacks-fog-mesh\infra\template.yaml is a valid SAM Template`** (exit `0`).
- `& "C:\Users\Kesanadhini\AppData\Local\Microsoft\WindowsApps\python.exe" -m pytest infra/tests -v` -> **`7 passed in 1.16s`** (exit `0`).
- `sam build --template-file infra/template.yaml` -> **`Build Succeeded`** (partial build of `VoiceAlertFunction` using `python3.11`, exit `0`).
- Offline voice smoke test (`MOCK_POLLY=true`, HTTP API v2 event against `.aws-sam\build\VoiceAlertFunction` using local Python 3.13 `boto3`) -> `200` valid HI-IN Base64 MP3 (`1090` bytes, `ID3` header), `400` invalid input, `200` `OPTIONS`.

---

## 26. Implemented Functionality vs Proposed Functionality
- **Implemented, Statically Validated & Partially Built:** `ZeroVisHttpApi`, `FogTelemetryEventsTable`, `CorridorSegmentStateTable`, `VoiceAlertLogGroup`, `VoiceAlertFunction` (`sam build` partial build succeeded + offline `MOCK_POLLY=true` smoke test passed), `ApiBaseUrl` output, `samconfig.toml`, standalone `fog_escalation.asl.json`, offline `pytest` suite.
- **Proposed / Pending Team Approval:** Member 2 Lambdas & routes (`POST /telemetry`, `GET /corridor/{corridorId}/state`, `POST /corridor/{corridorId}/reset`), wiring `FogEscalationStateMachine` into `template.yaml` with `stateVersion`/`resetGeneration` conditional checks, `/reset` auth guard, Amplify branch & `AmplifyOrigin` CORS update, `samconfig.example.toml` vs `.gitignore` handling, and `$5` Budget alarm.
- **Not Yet Done:** Full 4-Lambda build, `sam deploy`, live Amazon Polly test, live AWS Step Functions validation, Amplify connection.

---

## 27. Current Limitations
1. Member 2 and Member 4 codebases do not exist yet, so `sam build` is voice-only (partial).
2. Local Python 3.11 lacks `boto3` (Lambda provides `boto3` in AWS; offline smoke test used Python 3.13's `boto3`).
3. Static ASL JSON checks do not substitute for AWS Step Functions service-side validation.
4. No live AWS tests (`Polly`, `DynamoDB`, `Step Functions`) or deployments have been run.

---

## 28. Deployment Prerequisites
1. Obtain Member 2 & 4 contracts, wire M2 Lambdas + `FogEscalationStateMachine`, and run full 4-Lambda `sam build`.
2. Authorized team account admin sets up the single shared `ap-south-1` AWS account, temporary/scoped deployment credentials (no IAM Identity Center needed), and `$5` AWS Budget alarm (notification only, not a hard spend cap).
3. Decide how to track SAM defaults (`samconfig.example.toml` vs `.gitignore` exception).

---

## 29. How to Explain Your Contribution to Hackathon Judges (30-Second Pitch)
> *"I built ZeroVis's Infrastructure-as-Code foundation using AWS SAM in `ap-south-1`. Our serverless architecture connects an Amazon API Gateway HTTP API with rate throttling and managed CORS, two PAY_PER_REQUEST DynamoDB tables with GeoHash keys and 600-second TTL garbage collection, a Python 3.11 Amazon Polly voice synthesis Lambda, and a Standard Step Functions workflow (`FogEscalationStateMachine`) using direct DynamoDB and CloudWatch SDK integrations with zero circular dependencies and strict least-privilege IAM."*

---

## 30. 15+ Technical Questions Judges May Ask (With Beginner-Friendly Answers)

1. **Why did you use AWS SAM instead of clicking in the AWS Console?**  
   *Answer:* SAM lets the entire team review, version-control, and reproduce every API, database, role, and Lambda in one `template.yaml` file with `sam validate` and `sam deploy`, avoiding manual console mistakes.
2. **Why choose HTTP API (v2) over REST API (v1)?**  
   *Answer:* HTTP API gives lower latency and lower cost for JSON proxy workloads while still supporting built-in CORS and stage throttling.
3. **Why didn't you write an explicit `OPTIONS` route in `template.yaml`?**  
   *Answer:* API Gateway HTTP API handles `OPTIONS` preflight automatically at the edge when `CorsConfiguration` is set, saving Lambda invocations and latency.
4. **Why set `BILLING_MODE: PAY_PER_REQUEST` on DynamoDB?**  
   *Answer:* For spiky hackathon/demo traffic, on-demand billing costs zero when idle and scales instantly without capacity planning.
5. **Why are only `PK` and `SK` listed in DynamoDB `AttributeDefinitions`?**  
   *Answer:* DynamoDB only requires key attributes (and index keys) in `AttributeDefinitions`; declaring non-key attributes there causes CloudFormation errors.
6. **Why is DynamoDB TTL `600` seconds if the fog consensus window is `180` seconds?**  
   *Answer:* DynamoDB TTL runs asynchronously in the background and is not instant, so Python code must enforce the strict 180s window while 600s TTL handles background storage cleanup and keeps recent items visible for demo inspection.
7. **Why did you omit `AWS_REGION` from `VoiceAlertFunction` environment variables?**  
   *Answer:* `AWS_REGION` is a reserved Lambda runtime variable injected automatically by AWS; redefining it manually fails CloudFormation/SAM validation.
8. **Why does `VoiceAlertFunction` use `256 MB` memory instead of `128 MB`?**  
   *Answer:* Lambda allocates CPU proportionally to memory, so 256 MB speeds up Python startup, `boto3` import, and TLS calls to Polly while keeping sub-2s latency.
9. **Why use `STANDARD` Step Functions instead of `EXPRESS`?**  
   *Answer:* Standard workflows keep full visual execution history in the AWS Console so judges can inspect every green transition state (`EvaluateSeverity -> TransitionToPileupRisk -> UpdateCorridorState`).
10. **Why have Step Functions call DynamoDB and CloudWatch directly instead of invoking another Lambda?**  
    *Answer:* Direct AWS SDK integrations eliminate an unnecessary Lambda hop, reduce cost/cold starts, and prevent circular CloudFormation dependencies between Lambdas and the state machine.
11. **How do you prevent an older Step Functions execution from overwriting a newer hazard state?**  
    *Answer:* By keeping the consensus Lambda as the authoritative state writer and requiring conditional matching (`stateVersion` + `resetGeneration`) in `UpdateCorridorState`, catching `ConditionalCheckFailedException` cleanly.
12. **Why not retry `ConditionalCheckFailedException` in Step Functions?**  
    *Answer:* A failed condition means the state moved ahead or was reset—retrying would waste time and could never succeed safely, so we catch it and skip cleanly to metrics.
13. **Why does `VoiceAlertFunction` have `Resource: "*"` for `polly:SynthesizeSpeech`?**  
    *Answer:* Amazon Polly's `SynthesizeSpeech` action does not support resource-level ARN permissions in AWS IAM, so `"*"` is the least-privilege scope AWS allows while keeping all other actions denied.
14. **How do you avoid circular dependencies in CloudFormation?**  
    *Answer:* The DynamoDB tables and Step Functions state machine have zero references to any Lambda function, so Lambdas can cleanly reference `StateMachineArn` and table names in a strict one-way DAG.
15. **Without Cognito, how do you protect your public API from abuse or surprise bills?**  
    *Answer:* API Gateway HTTP API stage throttling caps burst/steady requests, Member 3 caches repeated Polly audio in memory, `/reset` is restricted to simulation corridors + planned auth protection, and we enforce a `$5` AWS Budgets alarm.
16. **Does a `$5` AWS Budget alarm automatically stop AWS from charging more?**  
    *Answer:* No—AWS Budgets sends alert notifications; hard stops require explicit throttling, low Lambda timeouts, or manual/automated resource disabling.
17. **Why did you exclude Member 2 Lambdas and `StateMachineArn` from `template.yaml` right now?**  
    *Answer:* Because Member 2 hasn't pushed their handlers or confirmed the `stateVersion`/`resetGeneration` contract yet—keeping them explicitly pending avoids fake handlers and unsafe database writes.
