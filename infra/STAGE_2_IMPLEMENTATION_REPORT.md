# ZeroVis — Stage 2 Implementation Report (`infra/`)

**Project:** ZeroVis (Winter Hacks 2026 — Team Impact Titans, Team Code: `4FA66F`)  
**Role:** Member 1 — AWS Infrastructure, Deployment & Step Functions Owner  
**Branch:** `feat/infra-aws` | **Owned Directory:** `infra/` | **Region:** `ap-south-1`

> **Prototype Disclaimer:** ZeroVis is a simulated collaborative expressway fog hazard detection and micro-visibility mesh prototype, not a validated real-world driving safety system. Nothing in this stage has been deployed to AWS.

---

## Lifecycle Status Legend (Strict Truthfulness Matrix)

| Component / Artifact | Implemented | Statically Validated | Locally Built (`sam build`) | Runtime Tested | Pending | Deployed |
|---|---|---|---|---|---|---|
| `infra/template.yaml` (HTTP API, 2 DynamoDB tables, `VoiceAlertFunction`, `VoiceAlertLogGroup`, Outputs) | Yes | Yes (`sam validate`, `sam validate --lint`, `pytest`) | Partial build succeeded (`VoiceAlertFunction` only; Python 3.11) | Voice mock smoke-tested offline | M2 Lambdas & SFN wiring | No |
| `infra/statemachine/fog_escalation.asl.json` (`STANDARD` ASL) | Yes (standalone ASL, Choice missing-path guard hardened) | Yes (JSON/structure checks via `pytest`; NOT AWS Step Functions service-validated) | N/A | No | Safe `stateVersion`/`resetGeneration` contract & `template.yaml` wiring | No |
| `infra/samconfig.toml` | Yes (ignored by root `.gitignore` line 21) | Yes (`pytest`) | N/A | N/A | Team decision on `samconfig.example.toml` vs `.gitignore` exception | No |
| `infra/tests/test_infra_offline.py` | Yes | Yes (`7 passed in 1.16s`) | N/A | Offline assertions only | N/A | N/A |
| Member 3 `backend/voice/` | Yes (synced to `feat/infra-aws` at `162bc72`) | Inspected & `py_compile` clean in Python 3.11 | Packaged inside `.aws-sam\build\VoiceAlertFunction` | Offline `MOCK_POLLY=true` HTTP API v2 smoke test passed (via local Python 3.13 `boto3`); live Polly untested | Live AWS Polly test | No |
| Member 2 (`backend/consensus/`, `backend/shared/`) | No | No | No | No | Full implementation & contracts | No |
| Member 4 (`frontend/`) | No | No | No | No | Full implementation & Amplify setup | No |

---

## 1. Environment Verification Results
Executed on `2026-12-17` in `D:\winter-hacks-fog-mesh`:
- `git branch --show-current`: `feat/infra-aws`
- `git --version`: `git version 2.55.0.windows.3`
- `py -3.11 --version`: `Python 3.11.9` (`C:\Users\Kesanadhini\AppData\Local\Programs\Python\Python311\python.exe`, first on `PATH`)
- `py -0p`: `-V:3.13 * ...Python313\python.exe` and `-V:3.11 ...Python311\python.exe`
- `python -m uv --version`: Failed on default Python 3.11 (`No module named uv`); `uv 0.13.17` + `pytest 9.1.1` + `PyYAML 6.0.3` are installed in `C:\Users\Kesanadhini\AppData\Local\Microsoft\WindowsApps\python.exe` (Python 3.13.14).
- `aws --version`: `aws-cli/2.44.2 Python/3.14.10 Windows/10 exe/AMD64` (available on PATH)
- `sam --version`: `SAM CLI, version 1.175.0` (available on PATH)

---

## 2. Git Fetch Results
- `git -c http.sslBackend=openssl fetch origin` succeeded cleanly without disabling TLS verification or modifying global Git settings.
- Remote branches verified:
  - `origin/main` -> `02362c6` (initial monorepo skeleton)
  - `origin/feat/voice-polly` -> `56e8546` (Member 3 voice engine)
  - `origin/dev` -> `162bc72` (PR #1 merging `feat/voice-polly` into `dev`)

---

## 3. Repository Synchronization Status
- `git merge-base --is-ancestor HEAD origin/dev` exited `0`, zero tracked modifications existed, and incoming files were strictly inside `backend/voice/`.
- **Stage 2B Sync Executed (Approved):** `git merge --ff-only origin/dev` fast-forwarded `feat/infra-aws` from `02362c6` to `162bc72`, bringing all 10 `backend/voice/` files into the local working tree while preserving every `infra/` file untouched.
- Note: `git check-ignore -v infra/samconfig.toml` confirmed root `.gitignore:21:samconfig.toml` ignores `infra/samconfig.toml`. Safe options are documented in [STAGE_2B_BUILD_VERIFICATION_REPORT.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_2B_BUILD_VERIFICATION_REPORT.md).

---

## 4. Files Created and Modified
Created strictly inside `infra/`:
1. [template.yaml](file:///D:/winter-hacks-fog-mesh/infra/template.yaml) — AWS SAM template (`zerovis` stack, `ap-south-1`).
2. [samconfig.toml](file:///D:/winter-hacks-fog-mesh/infra/samconfig.toml) — Non-secret SAM CLI validate/build/deploy config.
3. [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json) — Standalone Step Functions ASL definition (`FogEscalationStateMachine`).
4. [test_infra_offline.py](file:///D:/winter-hacks-fog-mesh/infra/tests/test_infra_offline.py) — Automated offline `pytest` validation suite.
5. [STAGE_2_IMPLEMENTATION_REPORT.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_2_IMPLEMENTATION_REPORT.md) — This report.
6. [STAGE_2_UNDERSTANDING_GUIDE.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_2_UNDERSTANDING_GUIDE.md) — Detailed beginner + technical guide.

Preserved unmodified: `STAGE_0_UNDERSTANDING_GUIDE.md`, `STAGE_1_INFRASTRUCTURE_SPEC.md`, `STAGE_1_UNDERSTANDING_GUIDE.md`, and all files outside `infra/`.

---

## 5. AWS Resources Implemented (`infra/template.yaml`)
- **`ZeroVisHttpApi`** (`AWS::Serverless::HttpApi`): Stage `$default`, conservative throttling (`ApiThrottleRateLimit=25`, `ApiThrottleBurstLimit=50`), managed CORS (`http://localhost:5173` + conditional `AmplifyOrigin`, methods `GET, POST, OPTIONS`), route `POST /voice/alert`.
- **`FogTelemetryEventsTable`** (`AWS::DynamoDB::Table`): `PAY_PER_REQUEST`, `PK` (`S`) / `SK` (`S`), TTL enabled on `expiresAt` (`600s` retention vs `180s` application consensus window; TTL deletion is asynchronous), `DeletionPolicy: Delete` (prototype cleanup).
- **`CorridorSegmentStateTable`** (`AWS::DynamoDB::Table`): `PAY_PER_REQUEST`, `PK` (`S`) / `SK` (`S`), no extra non-key `AttributeDefinitions` or unnecessary GSIs.
- **`VoiceAlertLogGroup`** (`AWS::Logs::LogGroup`): `/aws/lambda/${AWS::StackName}-voice-alert`, `RetentionInDays: 14` (configurable `7|14|30`).
- **`VoiceAlertFunction`** (`AWS::Serverless::Function`): `CodeUri: ../backend/voice/`, `Handler: handler.lambda_handler`, `Runtime: python3.11`, `MemorySize: 256`, `Timeout: 10`, `MOCK_POLLY` parameter (`false` default), no manual `AWS_REGION`, least-privilege `polly:SynthesizeSpeech` (`*`).

---

## 6. Member 3 Integration Results (`backend/voice/`)
- Verified in local working tree at `162bc72`: self-contained Python 3.11 package (`requirements.txt` empty since Lambda includes `boto3`), `handler.lambda_handler`, HTTP API v2 compatible, `Kajal` neural -> `Aditi` standard fallback, `MOCK_POLLY` flag, 256-entry LRU cache, structured JSON logs, and internal CORS/OPTIONS fallback.
- Wired into `infra/template.yaml` as `VoiceAlertFunction` (`POST /voice/alert`), compiled cleanly with `py -3.11 -m py_compile`, packaged cleanly via `sam build --template-file infra/template.yaml` into `.aws-sam\build\VoiceAlertFunction`, and smoke-tested offline with `MOCK_POLLY=true` (`200` valid HI-IN MP3 Base64, `400` validation error, `200` OPTIONS).
- Live Amazon Polly execution has **not** been tested.

---

## 7. Member 2 Integration Results (`backend/consensus/`, `backend/shared/`)
- **Status:** Still unavailable (`backend/consensus/`, `backend/shared/`, `backend/local_dev/` contain only `.gitkeep` on `origin/dev`).
- **Not Implemented / Not Faked:** `TelemetryFunction`, `CorridorStateFunction`, `CorridorResetFunction`, their API Gateway routes, and their IAM policies are intentionally excluded from `infra/template.yaml` and documented as pending.
- **Pending Contracts:** Exact handler names, `CodeUri` (`../backend/` if importing `shared/`), Python dependencies, confirmed env var names (`TELEMETRY_TABLE_NAME`, `CORRIDOR_STATE_TABLE_NAME`, `STATE_MACHINE_ARN`, `TELEMETRY_TTL_SECONDS`, `LOG_LEVEL`), `/reset` response schema & authorization, and concurrency contract.

---

## 8. Member 4 Findings (`frontend/`)
- **Status:** Unavailable (`frontend/` contains only `.gitkeep` on `origin/dev`).
- No `package.json`, build scripts, or Vite `dist/` config exist yet; Amplify build settings are intentionally not invented.
- `infra/template.yaml` prepares `AmplifyOrigin` parameter for CORS and outputs `ApiBaseUrl` for future `VITE_API_BASE_URL` wiring.

---

## 9. Step Functions Implementation Status
- **Created:** Standalone ASL file [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json) (`StartAt: EvaluateSeverity`, preserves all 7 locked state names + `InvalidEscalationInput` & `WorkflowFailed` fail states, validates all 8 locked input fields, uses direct `arn:aws:states:::dynamodb:updateItem` and `arn:aws:states:::aws-sdk:cloudwatch:putMetricData`, retries only transient errors, catches `DynamoDB.ConditionalCheckFailedException` cleanly).
- **Intentionally Excluded from `infra/template.yaml`:** Per Section 14 & 20, `FogEscalationStateMachine` and output `StateMachineArn` are **excluded** from `infra/template.yaml` until Member 2 approves the `stateVersion`/`resetGeneration` contract extension, preventing deployment of an incomplete/unsafe orchestration loop.

---

## 10. IAM Permissions
- **Implemented (`VoiceAlertFunction`):** `polly:SynthesizeSpeech` on `Resource: "*"` (required because Polly has no resource-level ARN scoping) + SAM-managed `AWSLambdaBasicExecutionRole` scoped to CloudWatch Logs.
- **Pending (`TelemetryFunction`, `CorridorStateFunction`, `CorridorResetFunction`, `FogEscalationStateMachine`):** Documented in `STAGE_1_INFRASTRUCTURE_SPEC.md` and reserved until Member 2 contracts are finalized. Zero human IAM users, keys, or admin roles created.

---

## 11. CloudFormation Dependency Analysis
- **Current Template (`infra/template.yaml`):** Strictly acyclic:
  - `ZeroVisHttpApi`, `FogTelemetryEventsTable`, `CorridorSegmentStateTable`, `VoiceAlertLogGroup` -> no resource dependencies.
  - `VoiceAlertFunction` -> depends on `VoiceAlertLogGroup` (`DependsOn`) and binds event to `ZeroVisHttpApi`.
  - `Outputs` -> `ApiBaseUrl` references `ZeroVisHttpApi`; table/function outputs reference existing resources.
- **Future Step Functions Wiring:** Direct DynamoDB/CloudWatch SDK integrations ensure `FogEscalationStateMachine` will never depend on `TelemetryFunction`, avoiding any circular dependency when `TelemetryFunction` references `StateMachineArn`.

---

## 12. Actual SAM Validation Results
- `sam validate --template-file infra/template.yaml --region ap-south-1`:
  - Output: `D:\winter-hacks-fog-mesh\infra\template.yaml is a valid SAM Template` (exit code `0`).
- `sam validate --lint --template-file infra/template.yaml --region ap-south-1`:
  - Output: `D:\winter-hacks-fog-mesh\infra\template.yaml is a valid SAM Template` (exit code `0`).
- *Note:* Static ASL parsing in `infra/tests/` does **not** prove AWS Step Functions service-side ASL acceptance (AWS service validation requires `aws stepfunctions validate-state-machine-definition` with credentials).

---

## 13. Actual Automated Test Results
Command: `& "C:\Users\Kesanadhini\AppData\Local\Microsoft\WindowsApps\python.exe" -m pytest infra/tests -v`
- Result: **7 passed in 1.38s** (exit code `0`):
  - `test_template_top_level_and_parameters` PASSED
  - `test_dynamodb_schemas_and_ttl` PASSED
  - `test_http_api_cors_and_throttling` PASSED
  - `test_voice_lambda_settings_iam_and_reserved_env_vars` PASSED
  - `test_no_circular_dependencies_and_valid_outputs` PASSED
  - `test_asl_structure_transitions_and_error_handling` PASSED
  - `test_samconfig_no_secrets_and_valid_defaults` PASSED

---

## 14. Actual SAM Build Results
- **Partial Build Succeeded (`VoiceAlertFunction` only):** `sam build --template-file infra/template.yaml` built `D:\winter-hacks-fog-mesh\backend\voice` with `runtime: python3.11`, `architecture: x86_64`, outputting `.aws-sam\build\VoiceAlertFunction` (`handler.py`, `polly_service.py`, `templates.py`, `requirements.txt`, etc.) and `.aws-sam\build\template.yaml` (`CodeUri: VoiceAlertFunction`, `Handler: handler.lambda_handler`).
- **Scope Caveat:** This is a voice-only partial build (NOT a 4-Lambda full-system build) because Member 2's 3 Lambdas are still pending. Local `py -3.11` lacks `boto3` (Lambda provides `boto3` at runtime); offline smoke test ran using local Python 3.13 `boto3 1.44.23` with temporary `MOCK_POLLY=true`.

---

## 15. Unresolved Concurrency Contracts
- Exact `stateVersion` (atomic increment) and `resetGeneration` (monotonically increasing reset epoch or equivalent lifecycle token) fields on `CorridorSegmentState` and whether they may be added as proposed extensions to the locked `FogEscalationStateMachine` input payload.
- Without `stateVersion` + `resetGeneration`, `lastUpdatedMs <= :ts` alone cannot prevent equal-timestamp collisions or delete-and-recreate races across asynchronous Step Functions executions.

---

## 16. Security Limitations
- No Cognito authentication on public endpoints (by blueprint design for judge testing); `POST /corridor/{corridorId}/reset` must NOT be deployed publicly without an agreed authorization mechanism (e.g., admin token/header or signed check) plus simulation corridor allowlisting.
- AWS Budgets `$5` alarm provides notification only—**not** a hard spending stop.

---

## 17. Remaining Blockers
1. Member 2 (`backend/consensus/`, `backend/shared/`) code and contracts missing.
2. Member 4 (`frontend/`) code and Amplify build config missing.
3. `stateVersion` / `resetGeneration` concurrency contract and `/reset` authorization unapproved.
4. Shared `ap-south-1` AWS account, temporary/scoped deployment identity, and `$5` Budget alarm not finalized.
5. Decision pending on how to handle `infra/samconfig.toml` vs root `.gitignore`.

---

## 18. Decisions Requiring Team Approval
1. Member 2 handler names, env var names, and `CodeUri: ../backend/` packaging.
2. `stateVersion` + `resetGeneration` extension for Step Functions conditional updates.
3. `/corridor/{corridorId}/reset` authorization guard and response JSON schema.
4. Shared `ap-south-1` AWS account, deployment identity, Amplify branch, and `$5` Budget alarm.
5. Team preference on `infra/samconfig.example.toml` vs `.gitignore` exception for `infra/samconfig.toml`.

---

## 19. Exact Next Steps
1. Collect Member 2 & Member 4 contracts -> wire `TelemetryFunction`, `CorridorStateFunction`, `CorridorResetFunction`, and `FogEscalationStateMachine` (`StateMachineArn` output) into `infra/template.yaml`.
2. Re-run `sam validate --lint`, `pytest infra/tests`, and full 4-Lambda `sam build` before Stage 3 deployment.
3. See [STAGE_2B_BUILD_VERIFICATION_REPORT.md](file:///D:/winter-hacks-fog-mesh/infra/STAGE_2B_BUILD_VERIFICATION_REPORT.md) for complete Stage 2B build & smoke-test evidence.
