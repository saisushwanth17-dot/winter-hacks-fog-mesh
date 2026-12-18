# ZeroVis — Stage 4 Deployment Readiness Checklist (`ap-south-1`)

**Project:** ZeroVis (`zerovis` SAM stack, `zerovis` Amplify app, `ap-south-1`)  
**Prototype Note:** ZeroVis is a simulation-based hackathon prototype, not a validated real-world driving safety system.

---

## 1. Backend Integration Readiness
- [x] Member 2 `feat/consensus-engine` (`89defc4`) merged into `dev` (`dc83c22`) and synced to `feat/infra-aws` (`ff8a288`).
- [x] `CodeUri: ../backend/` + `PYTHONPATH: /var/task:/var/task/consensus:/var/runtime` verified via `sam build` and Python 3.11 built-package import/smoke tests.
- [x] `TelemetryFunction`, `CorridorStateFunction`, and `VoiceAlertFunction` wired in `infra/template.yaml` with `TELEMETRY_TABLE_NAME`, `SEGMENT_TABLE_NAME`, and `MOCK_POLLY`.
- [ ] Member 2 implements atomic `stateVersion` + `resetGeneration` conditional writes in `telemetry_handler` (unblocks `FogEscalationStateMachine` + `StateMachineArn`).
- [ ] Member 2 restricts `reset_corridor_handler` to allowlisted simulation corridors (`CORRIDOR_NAMES`) and enforces authorization (unblocks `CorridorResetFunction`).
- [ ] Member 2 removes raw `str(exc)` from HTTP 500 error responses.

## 2. Build & Offline Validation
- [x] `sam validate --template-file infra/template.yaml --region ap-south-1` passes.
- [x] `sam validate --lint --template-file infra/template.yaml --region ap-south-1` passes.
- [x] `backend/voice/tests/test_voice.py` passes (`31/31` in Python 3.11 `.venv`).
- [x] `backend/consensus/tests/test_consensus.py` passes (`7/7` in Python 3.11 `.venv`).
- [x] `infra/tests/test_infra_offline.py` passes (`8/8` in Python 3.11 `.venv`).
- [x] Partial 3-of-4 `sam build` (`TelemetryFunction`, `CorridorStateFunction`, `VoiceAlertFunction`) passes without Docker.
- [ ] Full 4-Lambda + Step Functions `sam build` after Member 2 resolves remaining blockers.

## 3. Shared AWS Account & Security Prerequisites (Authorized Deployment Team)
- [ ] Authorized team account administrator confirms the **single shared `ap-south-1` AWS account** (where `$100` Winter Hacks credits apply).
- [ ] Root account protected with MFA and **not** used for CLI deployment.
- [ ] Scoped deployment identity configured (temporary STS role credentials preferred where supported; standard least-privilege IAM user if STS unavailable).
- [ ] **$5 AWS Budget alarm** created on the shared account (notifies all team emails; note: budget alarms notify only and do not impose a hard spending cap).
- [ ] Local `infra/samconfig.toml` created from [samconfig.example.toml](file:///D:/winter-hacks-fog-mesh/infra/samconfig.example.toml).

## 4. Stage 4 Live Deployment & Service Verification (`ap-south-1`)
- [ ] `sam deploy` succeeds in `ap-south-1` and prints `ApiBaseUrl` (and `StateMachineArn` once wired).
- [ ] AWS Step Functions service-side ASL validation (`aws stepfunctions validate-state-machine-definition`) passes on `infra/statemachine/fog_escalation.asl.json`.
- [ ] Live `POST /telemetry`, `GET /corridor/{corridorId}/state`, and `POST /voice/alert` (`MOCK_POLLY=false`) pass using synthetic data.
- [ ] Live Step Functions green execution graph, DynamoDB items, and CloudWatch JSON traces verified in AWS Console.

## 5. Frontend Amplify & End-to-End Verification
- [ ] Member 4 pushes `frontend/` React + Vite implementation and confirms build directory/command & deployment branch (`main` or `dev`).
- [ ] AWS Amplify app `zerovis` connected to `frontend/` in `ap-south-1` with `VITE_API_BASE_URL=<ApiBaseUrl>`.
- [ ] `AmplifyOrigin` parameter updated in `infra/template.yaml` and redeployed so API Gateway CORS allows the Amplify origin + `http://localhost:5173`.
- [ ] Full end-to-end demo flow passes 5 consecutive runs on the public Amplify URL with zero browser console/CORS errors.

## 6. Post-Hackathon Cleanup
- [ ] Run `sam delete --stack-name zerovis --region ap-south-1` after judging concludes if cleanup is desired.
