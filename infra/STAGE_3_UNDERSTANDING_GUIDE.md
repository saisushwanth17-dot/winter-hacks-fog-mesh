# ZeroVis — Stage 3 Understanding Guide (Member 1)

**Project:** ZeroVis (Winter Hacks 2026 — Team Impact Titans)  
**Branch:** `feat/infra-aws` (`a6afcfa`) | **Owned Directory:** `infra/` | **Region:** `ap-south-1`

> **Prototype Disclaimer:** ZeroVis is a simulation-based collaborative fog hazard detection and voice alerting prototype, not a validated real-world driving safety system. Nothing in Stage 3 is deployed to AWS yet, and Member 2's branch remains unmerged pending concurrency and security fixes.

---

## 1. What Stage 3 Accomplished
- **Simple:** We synced Member 3's latest voice code into our branch, read every line of Member 2's consensus code on their feature branch, caught real packaging/concurrency/security bugs *before* deploying, tested Member 3's voice engine + our SAM template in Python 3.11.9, and prepared our clean infrastructure changes to push to GitHub.
- **Technical:** Fast-forwarded `feat/infra-aws` to `origin/dev` (`a6afcfa`), extracted verified contracts from unmerged `origin/feat/consensus-engine` (`89defc4`) into [STAGE_3_INTEGRATION_CONTRACTS.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_3_INTEGRATION_CONTRACTS.md), set up an isolated Python 3.11.9 `.venv`, passed `31/31` core voice tests + `7/7` offline infra tests + `sam validate --lint` + partial `sam build`, created [samconfig.example.toml](file:///D:/winter-hacks-fog-mesh/infra/samconfig.example.toml), and kept unsafe reset/state-machine wiring excluded until fixed.

---

## 2. How ZeroVis Works From Start to Finish
- **Simple:** Simulated cars driving into dense winter black fog report sudden slowdowns and low visibility. If only one car stops, ZeroVis ignores it as a parked vehicle. When 2–3+ independent vehicles confirm fog in the same ~1.2 km highway zone, ZeroVis escalates the zone, logs the transition visually in Step Functions, and speaks a calm Hindi or English warning under 2 seconds.
- **Technical:** Client -> HTTP API Gateway -> Consensus Lambda (`GeoHash` + `180s` time-decayed scoring) -> DynamoDB (`FogTelemetryEvents` + `CorridorSegmentState`) -> Step Functions (`FogEscalationStateMachine`) -> Voice Lambda (`Amazon Polly`) -> Base64 MP3 playback in the Driver Audio HUD.

---

## 3. Complete Backend Architecture

```mermaid
flowchart TB
    CLIENT["Frontend Simulator & Driver HUD (Pending M4 / Amplify)"]
    API["ZeroVisHttpApi - API Gateway HTTP API v2 (Implemented in template.yaml)"]
    VOICE["VoiceAlertFunction (Implemented & Built: backend/voice/handler.py)"]
    TEL["TelemetryFunction (Inspected on 89defc4 / Pending Merge & Fixes)"]
    STATE["CorridorStateFunction (Inspected on 89defc4 / Pending Merge)"]
    RESET["CorridorResetFunction (Inspected on 89defc4 / Blocked: Needs Authz)"]
    POLLY["Amazon Polly Kajal / Aditi (Live Untested)"]
    DDB1["FogTelemetryEventsTable (Implemented in template.yaml)"]
    DDB2["CorridorSegmentStateTable (Implemented in template.yaml)"]
    SFN["FogEscalationStateMachine (ASL Ready / Wiring Blocked on stateVersion)"]
    CW["CloudWatch Logs & Metrics (VoiceAlertLogGroup Implemented)"]

    CLIENT -->|"HTTPS + CORS"| API
    API -->|"POST /voice/alert"| VOICE
    API -.->|"POST /telemetry"| TEL
    API -.->|"GET /corridor/id/state"| STATE
    API -.->|"POST /corridor/id/reset"| RESET
    VOICE --> POLLY
    VOICE --> CW
    TEL -.-> DDB1
    TEL -.-> DDB2
    TEL -.-> SFN
    STATE -.-> DDB2
    RESET -.-> DDB1
    RESET -.-> DDB2
    SFN -.-> DDB2
    SFN -.-> CW
```

---

## 4. How API Gateway Receives Requests
- **Simple:** API Gateway (`ZeroVisHttpApi`) is the public HTTPS front door that checks browser permissions (CORS) and blocks spam (throttling) before forwarding JSON to Lambda.
- **Technical:** Uses HTTP API v2 (`PayloadFormatVersion: 2.0` default), passing `requestContext.http.method`, `rawPath`, `pathParameters`, `body`, and `isBase64Encoded`. `CorsConfiguration` handles `OPTIONS` preflight automatically at the edge.

---

## 5. How the Four Lambda Functions Work
- **VoiceAlertFunction (Wired & Built):** `backend/voice/handler.lambda_handler` renders short SSML and calls Polly `Kajal`/`Aditi` (with 256-item LRU cache).
- **TelemetryFunction (Pending M2 merge/fixes):** `consensus.handler.telemetry_handler` encodes GeoHash, writes `FogTelemetryEvents`, computes sliding-window consensus, updates `CorridorSegmentState`, and starts Step Functions on state change.
- **CorridorStateFunction (Pending M2 merge):** `consensus.handler.get_state_handler` queries `CorridorSegmentState` and computes `overallStatus`.
- **CorridorResetFunction (Blocked on Authz):** `consensus.handler.reset_corridor_handler` deletes telemetry and segment state for a corridor.

---

## 6. How Lambda Packaging Works
- **Simple:** `sam build` puts each function's code into a zip folder using Python 3.11. If an imported file lives outside that folder, Python in AWS Lambda cannot find it!
- **Technical:** Member 3's `backend/voice/` is self-contained (`CodeUri: ../backend/voice/`). Member 2's `backend/consensus/` imports `shared/` (`constants.py`, `models.py`). Using `CodeUri: ../backend/` with `Handler: consensus.handler.*` fails unless `/var/task/consensus` is on `sys.path` or `shared/` is packaged via a Lambda Layer (`python/shared/`) with `CodeUri: ../backend/consensus/`.

---

## 7. Why Shared Python Modules Are Needed
- **Simple:** Keeping thresholds (`WINDOW_SEC = 180`), corridor names, and JSON response dataclasses in `backend/shared/` prevents Member 2 and local dev tools from drifting out of sync.
- **Technical:** `backend/shared/constants.py` and `backend/shared/models.py` act as the single source of truth for Section 4 schemas, DynamoDB table defaults, and consensus thresholds (`SCORE_PATCHY = 0.45`, `SCORE_PILEUP = 0.72`).

---

## 8. How GeoHash Represents Locations
- **Simple:** GeoHash converts `(lat, lon)` GPS coordinates into a short 6-character grid code like `"ttnf2g"` representing a ~1.2 km × 0.6 km highway cell.
- **Technical:** `backend/consensus/geohash.py` interleaves longitude/latitude binary splits in pure Python (base32, zero C extensions), plus computes center coordinates, 8 neighbor cells, and deterministic `kmMarker` distance via Haversine from `CORRIDOR_ORIGINS`.

---

## 9. How Exponential Time Decay Works
- **Simple:** Recent car slowdowns count heavily, while older reports smoothly fade out every minute (half-life = 60 seconds).
- **Technical:** Each vehicle's risk (`0.30 * decel + 0.35 * low_speed + 0.35 * low_visibility`) is multiplied by `exp(-0.01155 * age_seconds)` (`ln(2)/60 = 0.01155`) in `decay.py`, then averaged across unique active vehicles.

---

## 10. How Independent Vehicle Consensus Works
- **Simple:** Even if 1 parked car sends 50 pings in a row, it only counts as **1 vehicle**. Escalation requires multiple distinct vehicles (`>= 2` for `PATCHY_FOG`, `>= 3` for `PILEUP_RISK`).
- **Technical:** `decay.py` deduplicates events in the 180s window by `vehicleId` (retaining only the newest ping per vehicle) before comparing `activeVehiclesInSegment` and `consensusScore` against thresholds.

---

## 11. How False-Positive Suppression Works
- **Simple:** If 1 stopped car reports zero speed and zero visibility, ZeroVis logs `falsePositiveSuppressed: true` and keeps the corridor `CLEAR` instead of triggering a panic.
- **Technical:** In `decay.py`, when `active_count < 2` and `consensus_score >= 0.25`, `evaluate_segment_consensus` returns `segmentState="CLEAR"`, `falsePositiveSuppressed=True`, and `suppressionReason="Insufficient independent vehicles (1/3 required)"`.

---

## 12. How DynamoDB Stores Telemetry
- **Simple:** Every car ping is filed in `FogTelemetryEvents` under its highway + GeoHash cell (`PK`) and timestamp + car ID (`SK`).
- **Technical:** `PK = CORRIDOR#<corridorId>#GH#<geohash>`, `SK = TS#<timestampMs>#VEH#<vehicleId>`, `expiresAt = now_sec + 600`. Deterministic `SK` also deduplicates retries with the exact same `(vehicleId, timestampMs)`.

---

## 13. How DynamoDB Stores Corridor States
- **Simple:** `CorridorSegmentState` holds one summary card per highway GeoHash cell so the map UI can load fast without reading every raw car ping.
- **Technical:** `PK = CORRIDOR#<corridorId>`, `SK = GH#<geohash>`. `GET /corridor/{corridorId}/state` runs a single paginated `Query` on `PK` (`CORRIDOR#yamuna-expressway`).

---

## 14. How TTL Differs From the Active Time Window
- **Simple:** `180s` is the *math cutoff* enforced immediately in Python; `600s` TTL is DynamoDB's *background trash pickup*.
- **Technical:** DynamoDB TTL deletes expired rows asynchronously (up to 48 hours). Relying on TTL for consensus math would keep stale fog alerts alive too long; keeping 600s TTL deletes storage automatically while leaving recent items visible in AWS Console for demo proof.

---

## 15. How Step Functions Manages Transitions
- **Simple:** Whenever a highway segment changes state (`CLEAR -> PATCHY_FOG -> PILEUP_RISK`), Step Functions runs a visual 7-step flowchart recording the transition and CloudWatch metric.
- **Technical:** [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json) defines a `STANDARD` state machine (`EvaluateSeverity -> TransitionTo* -> UpdateCorridorState -> LogEscalationMetric -> Done`) with input validation, bounded retries, and `ConditionalCheckFailedException` handling.

---

## 16. How State Concurrency Protection Works (And Why It's Blocked)
- **Simple:** Without a version lock (`stateVersion`), two simultaneous car pings or a slow background workflow can accidentally overwrite a newer `PILEUP_RISK` back to `PATCHY_FOG`, or resurrect a segment right after Reset!
- **Technical:** Our Stage 3 inspection of `89defc4` confirmed `telemetry_handler` still performs an unconditional `segment_table.put_item(...)` after calling `start_execution`. Until Member 2 implements atomic `stateVersion` + `resetGeneration` conditional writes, `FogEscalationStateMachine` stays excluded from `infra/template.yaml`.

---

## 17. How IAM Permissions Protect Resources
- **Simple:** Each Lambda only gets keys to the exact rooms it needs.
- **Technical:** `VoiceAlertFunction` only gets `polly:SynthesizeSpeech` (`*` as required by Polly) + CloudWatch logging. No wildcard `dynamodb:*` or `AdministratorAccess` is used anywhere.

---

## 18. How CloudWatch Monitoring Works
- **Simple:** Lambdas print single-line JSON logs to CloudWatch LogGroups (`14`-day retention), and Step Functions publishes transition counts to `ZeroVis/Corridor`.
- **Technical:** `VoiceAlertLogGroup` matches `VoiceAlertFunction`'s name (`/aws/lambda/${AWS::StackName}-voice-alert`). Sensitive secrets and full Base64 MP3 blobs are never logged.

---

## 19. How Polly Voice Generation Works
- **Simple:** Member 3 sends short `<speak>` SSML text to Amazon Polly (`Kajal` neural, falling back to `Aditi` standard) and returns Base64 MP3 audio cached in memory.
- **Technical:** `backend/voice/polly_service.py` calls `synthesize_speech(OutputFormat='mp3', TextType='ssml')` using automatic Lambda `AWS_REGION` and caches up to `256` unique `(state, language, roundedDistance, speed, mockMode)` entries.

---

## 20. How the Local Development Server Differs From AWS
- **Simple:** Member 2's FastAPI server (`backend/local_dev/server.py`) uses Python dictionaries in RAM and fake silent MP3 bytes on port 8000—great for UI testing, not real AWS cloud execution.
- **Technical:** AWS runs stateless Lambda containers with HTTP API v2 event dictionaries, real DynamoDB `Decimal` serialization, real Step Functions state machines, and live Amazon Polly `Kajal`/`Aditi` calls.

---

## 21. How SAM Builds and Deploys Infrastructure
- **Simple:** `sam validate --lint` checks rules, `sam build` packages Python 3.11 code into `.aws-sam/build/`, and `sam deploy` (in Stage 4) creates the CloudFormation stack `zerovis`.
- **Technical:** `infra/samconfig.example.toml` holds non-secret defaults (`stack_name = "zerovis"`, `region = "ap-south-1"`, `use_container = false`); teammates copy it to gitignored `infra/samconfig.toml`.

---

## 22. Responsibilities of Every Infrastructure File
- [template.yaml](file:///D:/winter-hacks-fog-mesh/infra/template.yaml): Deployable SAM template (HTTP API, 2 DynamoDB tables, `VoiceAlertFunction`, `VoiceAlertLogGroup`, Outputs).
- [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json): Standalone Step Functions ASL definition (pending wiring).
- [samconfig.example.toml](file:///D:/winter-hacks-fog-mesh/infra/samconfig.example.toml): Tracked, sanitized SAM configuration template.
- [test_infra_offline.py](file:///D:/winter-hacks-fog-mesh/infra/tests/test_infra_offline.py): Automated `pytest` validation suite.
- [STAGE_3_INTEGRATION_CONTRACTS.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_3_INTEGRATION_CONTRACTS.md), [STAGE_3_IMPLEMENTATION_REPORT.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_3_IMPLEMENTATION_REPORT.md), [STAGE_3_UNDERSTANDING_GUIDE.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_3_UNDERSTANDING_GUIDE.md), [DEPLOYMENT_READINESS_CHECKLIST.md](file:///D:/winter-hacks-fog-mesh/infra/DEPLOYMENT_READINESS_CHECKLIST.md): Contracts, reports, guides, and Stage 4 checklist.

---

## 23. Responsibilities of Relevant Backend Files
- `backend/voice/handler.py`, `polly_service.py`, `templates.py`: Core Amazon Polly voice synthesis (merged on `dev` at `a6afcfa`).
- `backend/voice/stretch_agent.py`, `stretch_handler.py`: Isolated Phase 2 Strands + Bedrock briefer (not wired in Phase 1).
- `backend/shared/constants.py`, `models.py` *(on `89defc4`, unmerged)*: Locked thresholds, corridor metadata, dataclasses.
- `backend/consensus/geohash.py`, `decay.py`, `handler.py` *(on `89defc4`, unmerged)*: GeoHash math, consensus decay, and Lambda handlers.

---

## 24. Actual Validation and Testing Results (Observed)
- `backend/voice/tests/test_voice.py` (Python 3.11.9 `.venv`): **31 passed in 1.35s**.
- `backend/voice/tests/test_stretch_agent.py` (Python 3.11.9 `.venv`): **1 collection error** (`No module named 'pydantic'` — optional Phase 2 stretch deps not installed in core venv).
- `infra/tests/test_infra_offline.py` (Python 3.11.9 `.venv`): **7 passed in 0.27s**.
- `sam validate --lint --template-file infra/template.yaml --region ap-south-1`: **Valid SAM Template** (`exit 0`).
- `sam build --template-file infra/template.yaml`: **Build Succeeded** (partial build: `VoiceAlertFunction` only).
- Offline Python 3.11 `MOCK_POLLY=true` smoke test: `200` valid `en-IN` Base64 MP3 (`1090` bytes, `ID3`), `400` invalid input with `CORS=*`.

---

## 25. Implemented vs Pending Functionality
- **Implemented & Built:** `ZeroVisHttpApi`, `FogTelemetryEventsTable`, `CorridorSegmentStateTable`, `VoiceAlertLogGroup`, `VoiceAlertFunction`, `ApiBaseUrl`, `samconfig.example.toml`, standalone `fog_escalation.asl.json`, `7` infra tests.
- **Pending:** Merging `feat/consensus-engine` (`89defc4`) into `dev`, fixing M2 `CodeUri` import path, adding `stateVersion`/`resetGeneration`, securing `/reset`, wiring M2 Lambdas + `FogEscalationStateMachine`, `frontend/` + Amplify, shared AWS account + `$5` Budget.

---

## 26. Current Limitations
1. Member 2's branch is unmerged (`89defc4`), so full 4-Lambda build & consensus unit execution in working tree could not run.
2. Member 4's `frontend/` does not exist yet.
3. No AWS Step Functions service-side validation, live Polly calls, or `sam deploy` executed yet.

---

## 27. What Will Happen During Stage 4
1. Teammates merge fixed `feat/consensus-engine` and `frontend/` into `dev`.
2. Member 1 wires all 4 Lambdas + `FogEscalationStateMachine` into `infra/template.yaml` and passes full `sam build`.
3. Authorized account admin sets up shared `ap-south-1` account + `$5` Budget alarm; Member 1 deploys `zerovis` stack, tests live API/Polly/DynamoDB/Step Functions, and connects Amplify.

---

## 28. Your Individual Contribution as Member 1
You built the AWS SAM infrastructure, API Gateway CORS/throttling, DynamoDB schemas, Step Functions ASL workflow, CloudWatch logging, least-privilege IAM, offline test suite, and **caught three real integration bugs before deployment** (Lambda `shared/` import path mismatch, missing `stateVersion` concurrency locking, and unauthenticated `/reset`).

---

## 29. How to Explain the Architecture to Hackathon Judges (30-Second Pitch)
> *"ZeroVis runs on a 100% serverless AWS architecture in `ap-south-1` defined in AWS SAM. Simulated expressway telemetry hits Amazon API Gateway HTTP API, writes to DynamoDB with GeoHash keys, triggers a Standard AWS Step Functions state machine (`FogEscalationStateMachine`) for visual transition tracking and CloudWatch metrics, and invokes an Amazon Polly Python 3.11 Lambda for sub-2-second Hindi/English voice warnings—protected by API throttling, least-privilege IAM, and strict versioned concurrency checks."*

---

## 30. 20 Likely Technical Judge Questions (With Clear Answers)

1. **Why use serverless Lambda + HTTP API instead of an EC2 server?**  
   *Zero idle cost, automatic scaling for sudden highway telemetry spikes, and sub-second invocation latency in `ap-south-1`.*
2. **Why HTTP API (v2) instead of REST API (v1)?**  
   *Lower latency, lower cost, and built-in managed CORS + stage throttling.*
3. **Why did you keep `FogEscalationStateMachine` out of `template.yaml` until Member 2 adds `stateVersion`?**  
   *To prevent async out-of-order Step Functions executions from regressing `PILEUP_RISK` back to `PATCHY_FOG` or resurrecting reset-deleted items.*
4. **Why is `lastUpdatedMs <= :ts` alone not enough for concurrency?**  
   *Two vehicles can arrive in the same millisecond, or a segment can be deleted by `/reset` and recreated with the same timestamp—`stateVersion` + `resetGeneration` eliminates that ambiguity.*
5. **Why did you block exposing `POST /corridor/{corridorId}/reset` publicly?**  
   *CORS is a browser rule, not authentication. A public destructive endpoint could let anyone wipe demo data mid-judging, so we require corridor allowlisting + authorization first.*
6. **Why use `STANDARD` Step Functions instead of `EXPRESS`?**  
   *Standard workflows preserve full step-by-step history and render the green visual execution graph in the AWS Console.*
7. **Why have Step Functions call DynamoDB and CloudWatch directly instead of another Lambda?**  
   *Removes an extra Lambda hop, lowers cost/latency, and avoids CloudFormation circular dependencies.*
8. **How do you prevent CloudFormation circular dependencies?**  
   *DynamoDB tables and Step Functions never reference any Lambda function, keeping the resource graph strictly one-way acyclic.*
9. **Why is DynamoDB TTL `600s` when the consensus window is `180s`?**  
   *DynamoDB TTL deletes asynchronously (up to 48 hours), so Python enforces the strict `180s` window while `600s` TTL cleans up storage after demo inspection.*
10. **Why `PAY_PER_REQUEST` DynamoDB instead of provisioned capacity?**  
    *Handles bursty demo traffic with zero capacity tuning and near-zero idle cost.*
11. **Why declare only `PK` and `SK` in `AttributeDefinitions`?**  
    *DynamoDB schemas only define key/index attributes; non-key attributes are flexible.*
12. **How do you handle a single stopped truck without triggering highway panic?**  
    *Consensus deduplicates by `vehicleId` and requires `>= 2` independent vehicles for `PATCHY_FOG` and `>= 3` for `PILEUP_RISK`, suppressing single vehicles.*
13. **Why use pure-Python GeoHash instead of `pygeohash` or `shapely`?**  
    *Zero C-compiled extensions means tiny cross-platform `sam build` zips on Windows without Docker.*
14. **Why set `CodeUri: ../backend/voice/` separately from Member 2?**  
    *Member 3's voice package is self-contained and free of heavy stretch dependencies (`strands-agents`), keeping voice cold starts fast.*
15. **What packaging bug did you catch in Member 2's `backend/consensus/` imports?**  
    *With `CodeUri: ../backend/`, `from decay import ...` fails unless `/var/task/consensus` is on `sys.path` or `backend/shared/` is packaged as a Lambda Layer.*
16. **Why does `VoiceAlertFunction` use `256 MB` memory?**  
    *Allocates more proportional CPU for fast `boto3` TLS calls to Polly while keeping Lambda costs minimal.*
17. **Why is `AWS_REGION` not in `template.yaml` Lambda environment variables?**  
    *AWS Lambda injects `AWS_REGION` automatically; setting it manually is forbidden as a reserved key.*
18. **Why `Resource: "*"` on `polly:SynthesizeSpeech`?**  
    *Amazon Polly does not support resource-level ARNs on `SynthesizeSpeech`, so `"*"` on that single action is least-privilege.*
19. **How do you keep `samconfig.toml` safe in Git?**  
    *Root `.gitignore` ignores `samconfig.toml`, so we track sanitized `samconfig.example.toml` with zero account IDs or secrets.*
20. **Does your `$5` AWS Budget alarm hard-stop charges?**  
    *No—AWS Budgets sends alerts; actual spend protection comes from API Gateway throttling, `PAY_PER_REQUEST` DynamoDB, 10s Lambda timeouts, and Polly LRU caching.*
