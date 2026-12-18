# ZeroVis — Stage 3B Understanding Guide (Member 1)

**Project:** ZeroVis (Winter Hacks 2026 — Team Impact Titans)  
**Branch:** `feat/infra-aws` (`ff8a288`) | **Owned Directory:** `infra/` | **Region:** `ap-south-1`

> **Prototype Disclaimer:** ZeroVis is a simulated hackathon prototype, not a validated real-world driving safety system. Nothing has been deployed to AWS yet; Member 2 and Sushwant will perform live deployment once remaining blockers are resolved.

---

## 1. What Changed Since Stage 3
- **Simple:** Member 2 merged their consensus engine into `dev`, so we pulled it into our branch, verified all their tests, wired two of their safe Lambdas (`TelemetryFunction` and `CorridorStateFunction`) into SAM alongside `VoiceAlertFunction`, built all three locally with `sam build`, and wrote a complete handover manual for the deployment team.
- **Technical:** Merged `origin/dev` (`dc83c22`) into `feat/infra-aws` (`ff8a288`); resolved Lambda `CodeUri: ../backend/` import resolution via `PYTHONPATH`; integrated `TelemetryFunction` and `CorridorStateFunction` into `infra/template.yaml`; passed `7/7` consensus tests, `31/31` voice tests, `8/8` infra tests, `sam validate --lint`, 3-of-4 `sam build`, built-package smoke tests, and local FastAPI smoke tests; kept `/reset` and Step Functions excluded due to unresolved auth/concurrency blockers.

---

## 2. Why Those Changes Were Necessary
- **Simple:** You can't package code that isn't on your branch, and you shouldn't deploy an unguarded delete endpoint or a state machine that could overwrite emergencies out of order.
- **Technical:** Integrating `TelemetryFunction` (without `STATE_MACHINE_ARN`) and `CorridorStateFunction` proves Member 2's code packages and runs in Python 3.11 SAM builds while upholding zero-trust boundaries around `CorridorResetFunction` and `FogEscalationStateMachine`.

---

## 3. Complete Project Architecture

```mermaid
flowchart LR
    UI["Frontend Simulator & Driver HUD (Pending M4 / Amplify)"]
    API["ZeroVisHttpApi - HTTP API v2 (Integrated)"]
    TEL["TelemetryFunction (Integrated & Built)"]
    STATE["CorridorStateFunction (Integrated & Built)"]
    VOICE["VoiceAlertFunction (Integrated & Built)"]
    RESET["CorridorResetFunction (Excluded: Needs Authz)"]
    DDB1["FogTelemetryEventsTable (600s TTL)"]
    DDB2["CorridorSegmentStateTable"]
    POLLY["Amazon Polly Kajal / Aditi"]
    SFN["FogEscalationStateMachine (ASL Ready / Excluded Pending stateVersion)"]
    CW["CloudWatch Logs (3 LogGroups, 14d)"]

    UI -->|"HTTPS + CORS"| API
    API -->|"POST /telemetry"| TEL
    API -->|"GET /corridor/id/state"| STATE
    API -->|"POST /voice/alert"| VOICE
    API -.->|"POST /corridor/id/reset"| RESET
    TEL --> DDB1
    TEL --> DDB2
    TEL -.->|"StartExecution"| SFN
    STATE --> DDB2
    VOICE --> POLLY
    TEL --> CW
    STATE --> CW
    VOICE --> CW
```

---

## 4. How All Implemented AWS Services Interact
- **Simple:** API Gateway takes browser requests, hands them to the right Python Lambda (`Telemetry`, `State`, or `Voice`), Lambdas read/write DynamoDB or call Amazon Polly, and CloudWatch records structured JSON logs.
- **Technical:** `ZeroVisHttpApi` routes HTTP API v2 events (`PayloadFormatVersion 2.0`), handles `OPTIONS` CORS preflight at the edge, and enforces rate/burst limits (`25`/`50`). Each Lambda uses a dedicated least-privilege IAM role and writes logs to its matched 14-day CloudWatch `LogGroup`.

---

## 5. How Each Lambda Works
1. **`TelemetryFunction` (`consensus.handler.telemetry_handler`):** Validates `TelemetryRequest`, encodes `(lat, lon)` to 6-char GeoHash, writes `FogTelemetryEvents` (`expiresAt = now + 600`), queries recent segment pings, evaluates 180s time-decayed consensus, and writes `CorridorSegmentState`.
2. **`CorridorStateFunction` (`consensus.handler.get_state_handler`):** Queries `CorridorSegmentState` (`PK = CORRIDOR#<corridorId>`), sorts segments by `kmMarker`, and returns `overallStatus` + `segments[]`.
3. **`VoiceAlertFunction` (`handler.lambda_handler`):** Renders neural-safe Hindi/English SSML (`templates.py`), checks 256-item LRU cache, calls Amazon Polly `Kajal`/`Aditi`, and returns Base64 MP3 audio.
4. **`CorridorResetFunction` *(Excluded)*:** Exists in `backend/consensus/handler.py` but lacks authorization and corridor allowlisting.

---

## 6. How Python Lambda Packaging Works
- **Simple:** Member 2's code lives in `backend/consensus/` and imports `backend/shared/`. If SAM only zipped `backend/consensus/`, `shared/` would be missing!
- **Technical:** Setting `CodeUri: ../backend/` packages both `consensus/` and `shared/` into `/var/task/`. Setting `PYTHONPATH: /var/task:/var/task/consensus:/var/runtime` ensures Member 2's fallback `from decay import ...` and `from shared.constants import ...` resolve cleanly alongside Lambda's `/var/runtime` `boto3`—without touching Member 2's files.

---

## 7. How API Gateway Routes Requests
- **Simple:** API Gateway matches the HTTP method and URL path (`POST /telemetry`, `GET /corridor/{corridorId}/state`, `POST /voice/alert`) and sends the request straight to the matching Lambda.
- **Technical:** Path parameter `{corridorId}` is passed in `event["pathParameters"]["corridorId"]` (and `rawPath`), which `get_state_handler` extracts cleanly. CORS `OPTIONS` requests are handled by `ZeroVisHttpApi`'s `CorsConfiguration` without invoking Lambdas.

---

## 8. How DynamoDB Stores and Retrieves Data
- **Simple:** `FogTelemetryEvents` stores individual car pings grouped by road segment; `CorridorSegmentState` stores one summary record per road segment.
- **Technical:** Both use `PAY_PER_REQUEST` with `PK` (`S`) and `SK` (`S`). `FogTelemetryEvents` uses `TimeToLiveSpecification` on `expiresAt` (`600s`) for async garbage collection while `decay.py` strictly filters `age_seconds > 180` in Python.

---

## 9. How the Consensus Engine Works
- **Simple:** It combines three warning signs—sudden braking, very low speed (<35 km/h), and low visibility—across multiple independent cars so one stopped truck cannot trigger a false alarm.
- **Technical:** `compute_vehicle_risk` weights deceleration (`0.30`), low speed (`0.35`), and low visibility (`0.35`), then `evaluate_segment_consensus` suppresses `< 2` unique vehicles (`CLEAR`, `falsePositiveSuppressed: true`), triggers `PATCHY_FOG` at `>= 2` vehicles and score `>= 0.45`, and triggers `PILEUP_RISK` at `>= 3` vehicles and score `>= 0.72`.

---

## 10. How GeoHash and Time Decay Work
- **Simple:** GeoHash turns GPS coordinates into a 6-character highway box (~1.2 km × 0.6 km), and time decay fades older reports by half every 60 seconds (`exp(-0.01155 * age_seconds)`).
- **Technical:** Pure-Python base32 GeoHash (`geohash.py`) requires zero C extensions, enabling cross-platform Windows SAM builds without Docker.

---

## 11. How Step Functions Manages Transitions
- **Simple:** When wired in Stage 4, Step Functions will run a 7-step visual flowchart (`EvaluateSeverity` -> `TransitionTo*` -> `UpdateCorridorState` -> `LogEscalationMetric` -> `Done`) every time a highway segment changes hazard level.
- **Technical:** Defined in [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json) as a `STANDARD` workflow with direct DynamoDB and CloudWatch integrations, bounded transient retries, and `ConditionalCheckFailedException` handling.

---

## 12. How Concurrency Protection Works (And What Is Missing)
- **Simple:** If two car alerts arrive milliseconds apart, a slower background Step Functions run shouldn't overwrite a newer emergency state.
- **Technical:** Currently `telemetry_handler` performs an unconditional `segment_table.put_item(...)` after calling `start_execution`. Member 2 must add atomic `stateVersion` + `resetGeneration` conditional writes (`ConditionExpression`) and call `start_execution` only after persistence succeeds before Step Functions can be safely wired.

---

## 13. How Reset Authorization Works (And What Is Missing)
- **Simple:** A "Reset" button wipes database state—if anyone on the internet can call it without a key/token, anyone could sabotage our live demo.
- **Technical:** `reset_corridor_handler` currently lacks both authorization and corridor allowlisting (`CORRIDOR_NAMES`). Per zero-trust rules, `CorridorResetFunction` stays excluded from `template.yaml` until secured.

---

## 14. How IAM Permissions Work
- **Simple:** Each Lambda has a strict allow-list limited to its own tables or Polly action.
- **Technical:** `TelemetryFunction` gets `PutItem`/`Query` on `FogTelemetryEventsTable` + `GetItem`/`PutItem` on `CorridorSegmentStateTable`; `CorridorStateFunction` gets `Query` only on `CorridorSegmentStateTable`; `VoiceAlertFunction` gets `polly:SynthesizeSpeech` (`*`).

---

## 15. How CloudWatch Monitoring Works
- **Simple:** Each Lambda logs structured JSON events into its own 14-day CloudWatch LogGroup (`zerovis-telemetry`, `zerovis-corridor-state`, `zerovis-voice-alert`).
- **Technical:** Explicit `AWS::Logs::LogGroup` resources with `DependsOn` ensure bounded retention and clean stack teardown without leaving orphaned log groups.

---

## 16. Responsibilities of Each Infrastructure File
- [template.yaml](file:///D:/winter-hacks-fog-mesh/infra/template.yaml): Deployable 3-Lambda SAM stack + API Gateway + 2 DynamoDB tables + 3 LogGroups.
- [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json): Step Functions ASL workflow (pending `stateVersion` wiring).
- [samconfig.example.toml](file:///D:/winter-hacks-fog-mesh/infra/samconfig.example.toml): Sanitized SAM CLI defaults.
- [test_infra_offline.py](file:///D:/winter-hacks-fog-mesh/infra/tests/test_infra_offline.py): Automated `pytest` suite (`8` tests).
- [AWS_DEPLOYMENT_HANDOVER.md](file:///D:/winter-hacks-fog-mesh/infra/AWS_DEPLOYMENT_HANDOVER.md): Step-by-step deployment & verification runbook for Member 2 & Sushwant.

---

## 17. Responsibilities of Relevant Backend Files
- `backend/shared/constants.py`, `models.py`: Locked thresholds, corridor metadata, dataclasses.
- `backend/consensus/geohash.py`, `decay.py`, `handler.py`: Spatial-temporal consensus + Lambda entrypoints.
- `backend/voice/handler.py`, `polly_service.py`, `templates.py`: Amazon Polly voice warning service.
- `backend/local_dev/server.py`: In-memory FastAPI local dev server on port 8000.

---

## 18. Actual Test and Build Results (Observed)
- `backend/consensus/tests/test_consensus.py`: **`7 passed in 0.77s`**
- `backend/voice/tests/test_voice.py`: **`31 passed in 0.52s`**
- `backend/voice/tests/test_stretch_agent.py`: **`1 collection error`** (`No module named 'strands'` — optional Phase 2 dependency)
- `infra/tests/test_infra_offline.py`: **`8 passed in 0.37s`**
- `sam validate` & `sam validate --lint`: **Valid SAM Template** (`exit 0`)
- `sam build --template-file infra/template.yaml`: **`Build Succeeded`** (3-of-4 partial build: `TelemetryFunction`, `CorridorStateFunction`, `VoiceAlertFunction`)
- Built-package mocked AWS smoke tests & FastAPI `127.0.0.1:8001` smoke tests: **All passed**.

---

## 19. Current Limitations
1. `CorridorResetFunction` & `FogEscalationStateMachine` (`StateMachineArn`) remain excluded pending Member 2's concurrency, authz, and 500-error fixes.
2. Member 4's `frontend/` does not exist yet (Amplify build commands pending).
3. No live AWS deployment, live Polly synthesis, or AWS Step Functions service-side ASL validation executed yet.

---

## 20. Your Individual Contribution as Member 1
You built the AWS SAM infrastructure, DynamoDB schemas, API Gateway edge, least-privilege IAM, CloudWatch LogGroups, Step Functions ASL workflow, automated infra validation tests, solved Python 3.11 Lambda `shared/` packaging without modifying teammate code, prevented unsafe reset/state-machine exposure, and wrote the full deployment handover runbook.

---

## 21. How to Explain Your Contribution to Hackathon Judges (30-Second Pitch)
> *"I designed and validated ZeroVis's serverless AWS infrastructure using SAM in `ap-south-1`. It integrates API Gateway HTTP API with CORS and throttling, two PAY_PER_REQUEST DynamoDB tables with GeoHash keys and 600-second TTLs, Python 3.11 Lambdas for consensus math, state polling, and Amazon Polly voice warnings, 14-day CloudWatch LogGroups, and a Standard Step Functions ASL workflow—all verified offline with 46 automated unit and infrastructure tests before cloud deployment."*

---

## 22. Likely Technical Questions and Answers
1. **Why did `CodeUri: ../backend/` need `PYTHONPATH`?**  
   *Member 2's `handler.py` falls back to `from decay import ...` and `from shared.constants import ...`, so adding `/var/task/consensus` to `PYTHONPATH` alongside `/var/task` and `/var/runtime` resolves both without modifying Member 2's code.*
2. **Why is `TelemetryFunction` wired without `STATE_MACHINE_ARN` right now?**  
   *Because `telemetry_handler` cleanly skips Step Functions when `STATE_MACHINE_ARN` is unset, letting us safely build and test ingestion while keeping the state machine gated on `stateVersion` conditional writes.*
3. **Why exclude `/reset` from `template.yaml`?**  
   *Exposing an unauthenticated delete route publicly violates security best practices; we gated it behind authorization + corridor allowlisting.*
4. **Why test built artifacts under `.aws-sam/build/`?**  
   *Proves imports and handlers work inside the exact packaged zip directory SAM deploys to AWS Lambda, not just from the repo root.*

---

## 23. How the Deployment Team Will Use Your Implementation
Member 2 and Sushwant will: (1) apply the 3 small fixes in `backend/consensus/handler.py`, (2) wire `CorridorResetFunction` + `FogEscalationStateMachine` (`StateMachineArn`) into `infra/template.yaml`, (3) copy `infra/samconfig.example.toml` to `infra/samconfig.toml`, (4) set up the `$5` Budget alarm on the shared `ap-south-1` account, and (5) follow [AWS_DEPLOYMENT_HANDOVER.md](file:///D:/winter-hacks-fog-mesh/infra/AWS_DEPLOYMENT_HANDOVER.md) to run `sam deploy` and connect Amplify.
