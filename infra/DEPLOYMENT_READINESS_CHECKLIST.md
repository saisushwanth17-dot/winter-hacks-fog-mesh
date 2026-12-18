# ZeroVis — Stage 4 Deployment Readiness Checklist (`ap-south-1`)

**Project:** ZeroVis (`zerovis` SAM stack, `zerovis` Amplify app, `ap-south-1`)  
**Prototype Note:** ZeroVis is a simulation-based hackathon prototype, not a validated real-world driving safety system.

---

## 1. Backend Integration Readiness
- [ ] Member 2 merges `feat/consensus-engine` (with fixes) into `dev`, and `feat/infra-aws` fast-forwards cleanly.
- [ ] Member 2 confirms `CodeUri` packaging (`shared` Lambda Layer with `../backend/consensus/` OR `../backend/` import fix) so `from shared...` and `from decay...` resolve in Python 3.11 Lambda.
- [ ] Member 2 implements atomic `stateVersion` + `resetGeneration` conditional writes in `telemetry_handler` before `start_execution`.
- [ ] Member 2 restricts `reset_corridor_handler` to allowlisted simulation corridors (`CORRIDOR_NAMES`) and enforces authorization (preventing unauthenticated destructive resets).
- [ ] `infra/template.yaml` updated with `TelemetryFunction`, `CorridorStateFunction`, `CorridorResetFunction`, `FogEscalationStateMachine`, `SEGMENT_TABLE_NAME`, `TELEMETRY_TABLE_NAME`, `STATE_MACHINE_ARN`, and `StateMachineArn` output.

## 2. Full Build & Offline Validation
- [x] `sam validate --template-file infra/template.yaml --region ap-south-1` passes (currently partial voice + core stack).
- [x] `sam validate --lint --template-file infra/template.yaml --region ap-south-1` passes.
- [x] `backend/voice/tests/test_voice.py` passes (`31/31` in Python 3.11 `.venv`).
- [ ] Member 2 `backend/consensus/tests/` passes in Python 3.11 `.venv`.
- [ ] Full 4-Lambda `sam build --template-file infra/template.yaml` produces `TelemetryFunction/`, `CorridorStateFunction/`, `CorridorResetFunction/`, `VoiceAlertFunction/`, and `template.yaml` without Docker.

## 3. Shared AWS Account & Security Prerequisites
- [ ] Authorized team account administrator confirms the **single shared `ap-south-1` AWS account** (where `$100` Winter Hacks credits apply).
- [ ] Root account protected with MFA and **not** used for CLI deployment.
- [ ] Scoped deployment identity created (temporary STS role credentials preferred where supported; standard least-privilege IAM user if STS unavailable — IAM Identity Center is not required).
- [ ] **$5 AWS Budget alarm** created on the shared account (notifies all team emails; note: budget alarms notify only and do not impose a hard spending cap).
- [ ] Local `infra/samconfig.toml` created from [samconfig.example.toml](file:///D:/winter-hacks-fog-mesh/infra/samconfig.example.toml) (`Copy-Item infra/samconfig.example.toml infra/samconfig.toml`), never committed.

## 4. Stage 4 Live Deployment & Service Verification (`ap-south-1`)
- [ ] `sam deploy --template-file infra/template.yaml --stack-name zerovis --region ap-south-1` succeeds cleanly and prints `ApiBaseUrl` and `StateMachineArn`.
- [ ] AWS Step Functions service-side ASL validation (`aws stepfunctions validate-state-machine-definition`) passes on `infra/statemachine/fog_escalation.asl.json`.
- [ ] Live `POST /telemetry` test: single parked car suppressed (`CLEAR`), 3-car convoy escalates (`PATCHY_FOG -> PILEUP_RISK`) and starts `FogEscalationStateMachine`.
- [ ] Live Step Functions Console shows green execution graph (`EvaluateSeverity -> TransitionToPileupRisk -> UpdateCorridorState -> LogEscalationMetric -> Done`).
- [ ] Live `GET /corridor/{corridorId}/state` returns updated DynamoDB items (`FogTelemetryEvents` with `expiresAt` TTL + `CorridorSegmentState`).
- [ ] Live `POST /voice/alert` (`MOCK_POLLY=false`) synthesizes real Hindi (`hi-IN`) & English (`en-IN`) Base64 MP3 via Amazon Polly (`Kajal`/`Aditi`).
- [ ] Live `POST /corridor/{corridorId}/reset` rejects unauthorized requests and cleanly resets authorized simulation data.
- [ ] CloudWatch Logs show structured JSON traces with latency & consensus scores (no leaked secrets/audio blobs), and `ZeroVis/Corridor` metrics appear.

## 5. Frontend Amplify & End-to-End Verification
- [ ] Member 4 pushes `frontend/` React + Vite implementation and confirms build directory/command & deployment branch (`main` or `dev`).
- [ ] AWS Amplify app `zerovis` connected to `frontend/` in `ap-south-1` with `VITE_API_BASE_URL=<ApiBaseUrl>`.
- [ ] `AmplifyOrigin` parameter updated in `infra/template.yaml` and redeployed so API Gateway HTTP API CORS allows the exact Amplify HTTPS URL + `http://localhost:5173`.
- [ ] Full end-to-end demo flow passes 5 consecutive runs on the public Amplify URL with zero browser console/CORS errors.

## 6. Post-Hackathon Cleanup (After Judging)
- [ ] Delete/teardown temporary test stacks if applicable (`sam delete --stack-name zerovis --region ap-south-1`) once judging window concludes so idle charges stay zero.
