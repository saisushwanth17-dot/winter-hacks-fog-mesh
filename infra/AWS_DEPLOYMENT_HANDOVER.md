# ZeroVis — AWS Deployment Handover Guide (`ap-south-1`)

**Prepared By:** Member 1 (AWS Infrastructure, Deployment & Step Functions Owner)  
**Handover Recipients:** Member 2 & Sushwant (Authorized Deployment Team)  
**Project:** ZeroVis (Winter Hacks 2026 — Team Impact Titans, Team Code: `4FA66F`)  
**Repository:** `https://github.com/saisushwanth17-dot/winter-hacks-fog-mesh`  
**Branch:** `feat/infra-aws` | **Region:** `ap-south-1` | **SAM Stack:** `zerovis` | **Amplify App:** `zerovis`

> **Prototype Disclaimer:** ZeroVis is a simulated hackathon prototype, not a validated real-world driving safety system. Do **not** commit AWS credentials, tokens, or account IDs into this repository.

---

## 1. Exact Source Commits & Current Integration Scope

| Component | Branch / Commit | Current SAM Status |
|---|---|---|
| Core Voice Lambda (`VoiceAlertFunction`) | `dev` @ `dc83c22` (`backend/voice/` core from `56e8546`) | **Integrated & Built (`POST /voice/alert`)** |
| Telemetry & State Lambdas (`TelemetryFunction`, `CorridorStateFunction`) | `dev` @ `dc83c22` (`feat/consensus-engine` @ `89defc4`) | **Integrated & Built (`POST /telemetry`, `GET /corridor/{corridorId}/state`; `STATE_MACHINE_ARN` omitted)** |
| Reset Lambda (`CorridorResetFunction`) | `dev` @ `dc83c22` | **Intentionally Excluded** (lacks authorization & corridor allowlisting) |
| Step Functions (`FogEscalationStateMachine`) | [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json) | **Intentionally Excluded** (lacks `stateVersion` / `resetGeneration` conditional writes in `telemetry_handler`) |
| Frontend (`frontend/`) | Pending Member 4 | **Unavailable** (Amplify build config pending) |

---

## 2. Implemented Architecture & AWS Resources (`infra/template.yaml`)

- **`ZeroVisHttpApi`** (`AWS::Serverless::HttpApi`): `$default` stage, throttling (`25` RPS / `50` burst), managed CORS (`http://localhost:5173` + optional `AmplifyOrigin`).
- **`FogTelemetryEventsTable`** (`AWS::DynamoDB::Table`): `PAY_PER_REQUEST`, `PK` (`S`), `SK` (`S`), TTL enabled on `expiresAt` (`600s` async cleanup; `180s` consensus window enforced in Python).
- **`CorridorSegmentStateTable`** (`AWS::DynamoDB::Table`): `PAY_PER_REQUEST`, `PK` (`S`), `SK` (`S`).
- **`TelemetryFunction`**: `CodeUri: ../backend/`, `Handler: consensus.handler.telemetry_handler`, `python3.11`, `TELEMETRY_TABLE_NAME`, `SEGMENT_TABLE_NAME`, `PYTHONPATH: /var/task:/var/task/consensus:/var/runtime`.
- **`CorridorStateFunction`**: `CodeUri: ../backend/`, `Handler: consensus.handler.get_state_handler`, `python3.11`, `SEGMENT_TABLE_NAME`, `PYTHONPATH: /var/task:/var/task/consensus:/var/runtime`.
- **`VoiceAlertFunction`**: `CodeUri: ../backend/voice/`, `Handler: handler.lambda_handler`, `python3.11`, `MOCK_POLLY: !Ref MockPolly` (`false` default), `polly:SynthesizeSpeech` (`*`).
- **CloudWatch LogGroups:** `TelemetryLogGroup`, `CorridorStateLogGroup`, `VoiceAlertLogGroup` (`RetentionInDays: 14`).

---

## 3. Prerequisites & Account Setup (For Authorized Account Admin Only)

### Local Tooling Versions Verified
- **Git:** `2.55.0+` (on Windows, use `-c http.sslBackend=openssl` if Schannel throws `SEC_E_UNTRUSTED_ROOT`)
- **Python:** `3.11.9` (`py -3.11`)
- **AWS CLI:** `2.44.2+`
- **AWS SAM CLI:** `1.175.0+` (no Docker required; `use_container = false`)

### Authorized Shared AWS Account Checklist
1. Use the **single designated shared AWS account** in `ap-south-1` (where Winter Hacks `$100` credits are applied).
2. Enable MFA on the root account; **never** deploy using root credentials.
3. Configure temporary STS role credentials (preferred where supported) or a scoped deployment IAM identity via `aws configure` locally outside the repo. *(IAM Identity Center is not required on a single account.)*
4. **Create a `$5` AWS Budget Alarm** notifying all team emails before running `sam deploy`. *(Important: AWS Budgets notifications do **not** enforce a hard spending stop.)*

---

## 4. Deployment Configuration Parameters (`infra/template.yaml`)

Copy the sanitized example config to your local gitignored config file before deploying:
```powershell
Copy-Item infra/samconfig.example.toml infra/samconfig.toml
```

| Parameter | Default | Purpose |
|---|---|---|
| `AmplifyOrigin` | `""` | Add live `https://<app-id>.amplifyapp.com` origin after Amplify deploy |
| `MockPolly` | `"false"` | Keep `"false"` in cloud for live Amazon Polly `Kajal`/`Aditi` |
| `LogRetentionDays` | `14` | CloudWatch Logs retention (`7`, `14`, or `30`) |
| `ApiThrottleRateLimit` | `25` | HTTP API steady-state requests/sec |
| `ApiThrottleBurstLimit` | `50` | HTTP API burst limit |

---

## 5. SAM Validation, Build & Deployment Procedure (For Authorized Deployment Team)

*(Do NOT execute until Member 2's remaining blockers are resolved if deploying the full 4-Lambda + Step Functions stack.)*

```powershell
# 1. Validate & lint from repository root
sam validate --template-file infra/template.yaml --region ap-south-1
sam validate --lint --template-file infra/template.yaml --region ap-south-1

# 2. Build Python 3.11 packages without Docker
sam build --template-file infra/template.yaml

# 3. Deploy to ap-south-1 (review changeset before confirming)
sam deploy --template-file .aws-sam/build/template.yaml --stack-name zerovis --region ap-south-1 --capabilities CAPABILITY_IAM --resolve-s3 --confirm-changeset
```

### Expected CloudFormation Outputs
- `ApiBaseUrl` (currently defined) — Base HTTPS URL for frontend `VITE_API_BASE_URL`
- `FogTelemetryEventsTableName`
- `CorridorSegmentStateTableName`
- `TelemetryFunctionName`
- `CorridorStateFunctionName`
- `VoiceAlertFunctionName`
- `StateMachineArn` *(pending until `FogEscalationStateMachine` is wired safely)*

---

## 6. Post-Deployment Verification Procedures (Synthetic Data Only)

### A. API Gateway Smoke Tests (`PowerShell`)
```powershell
$ApiBase = "<ApiBaseUrl-from-Outputs>"

# 1. Single parked car (expect falsePositiveSuppressed = true, CLEAR)
Invoke-RestMethod -Method Post -Uri "$ApiBase/telemetry" -ContentType "application/json" -Body '{"vehicleId":"VEH-DEMO-1","corridorId":"yamuna-expressway","lat":28.2145,"lon":77.5621,"speedKmph":0,"prevSpeedKmph":0,"visibilityScore":0.0,"timestampMs":1766025600000}'

# 2. Poll corridor state
Invoke-RestMethod -Method Get -Uri "$ApiBase/corridor/yamuna-expressway/state"

# 3. Live Amazon Polly synthesis (expect voiceId = Kajal or Aditi, non-empty audioBase64)
Invoke-RestMethod -Method Post -Uri "$ApiBase/voice/alert" -ContentType "application/json" -Body '{"corridorId":"yamuna-expressway","geohash":"ttp0sb","state":"PILEUP_RISK","language":"hi-IN","distanceMeters":400,"recommendedSpeedKmph":25}'
```

### B. DynamoDB Verification
```powershell
aws dynamodb scan --table-name "<FogTelemetryEventsTableName>" --max-items 5 --region ap-south-1
aws dynamodb scan --table-name "<CorridorSegmentStateTableName>" --max-items 5 --region ap-south-1
```
Verify `FogTelemetryEvents` has `expiresAt` (`now + 600`) and TTL status `ENABLED`.

### C. Step Functions Verification *(Once Wired in Stage 4)*
1. Validate ASL server-side before wiring:
   ```powershell
   aws stepfunctions validate-state-machine-definition --definition file://infra/statemachine/fog_escalation.asl.json --region ap-south-1
   ```
2. After wiring and triggering a 3-car convoy escalation, list executions and inspect the green visual graph in AWS Console (`ap-south-1`):
   ```powershell
   aws stepfunctions list-executions --state-machine-arn "<StateMachineArn>" --region ap-south-1
   ```

### D. Polly & CloudWatch Verification
- Confirm `VoiceAlertFunction` returns `mimeType: "audio/mpeg"` with valid Base64 MP3 audio (`Kajal` neural or `Aditi` fallback).
- Tail structured JSON logs in CloudWatch:
  ```powershell
  aws logs tail "/aws/lambda/zerovis-telemetry" --since 15m --region ap-south-1
  aws logs tail "/aws/lambda/zerovis-voice-alert" --since 15m --region ap-south-1
  ```

---

## 7. Amplify Hosting & CORS Handover (Pending Member 4 `frontend/`)
- **Amplify App Name:** `zerovis` | **Region:** `ap-south-1` | **Frontend Folder:** `frontend/`
- Build commands and output directory are **pending** Member 4 pushing `frontend/package.json` and Vite config.
- Once Member 4 pushes `frontend/`:
  1. Connect Amplify app `zerovis` to the approved deployment branch (`main` or `dev`).
  2. Set Amplify environment variable `VITE_API_BASE_URL=<ApiBaseUrl>`.
  3. Copy the live Amplify URL (`https://<id>.amplifyapp.com`) and redeploy SAM with `--parameter-overrides AmplifyOrigin=https://<id>.amplifyapp.com` so API Gateway HTTP API CORS permits browser `fetch()` calls.

---

## 8. Cost Precautions, Troubleshooting & Cleanup
- **Cost Precautions:** Serverless `PAY_PER_REQUEST` DynamoDB, HTTP API v2 throttling (`25` RPS / `50` burst), `10s` Lambda timeouts, `14`-day log retention, Polly 256-entry LRU cache, and `$5` Budget alarm.
- **Troubleshooting:**
  - *CORS errors in browser:* Confirm `AmplifyOrigin` parameter matches exact `https://...` origin (no trailing slash).
  - *`ModuleNotFoundError` in consensus Lambdas:* Confirm `PYTHONPATH` includes `/var/task:/var/task/consensus:/var/runtime`.
  - *500 on `/voice/alert`:* Check CloudWatch `/aws/lambda/zerovis-voice-alert` for `polly:SynthesizeSpeech` IAM or region mismatches.
- **Cleanup After Hackathon:**
  ```powershell
  sam delete --stack-name zerovis --region ap-south-1 --no-prompts
  ```

---

## 9. Remaining Deployment Blockers Before Full Production Demo
1. Member 2 must implement `stateVersion` + `resetGeneration` conditional writes in `telemetry_handler` (unblocking `FogEscalationStateMachine` + `StateMachineArn`).
2. Member 2 must add authorization + simulation corridor allowlisting to `reset_corridor_handler` (unblocking `CorridorResetFunction`).
3. Member 2 should sanitize `500` error responses (stop returning raw `str(exc)`).
4. Member 4 must push `frontend/` so Amplify build settings can be verified.
5. Shared `ap-south-1` AWS account, scoped deployment credentials, and `$5` Budget alarm must be provisioned.
