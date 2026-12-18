# ZeroVis — Stage 2B Build Verification Report & Guide (`infra/`)

**Project:** ZeroVis (Winter Hacks 2026 — Team Impact Titans, Team Code: `4FA66F`)  
**Role:** Member 1 — AWS Infrastructure, Deployment & Step Functions Owner  
**Branch:** `feat/infra-aws` (`162bc72`) | **Owned Directory:** `infra/` | **Region:** `ap-south-1`

> **Prototype Disclaimer:** ZeroVis is a simulated collaborative expressway fog hazard detection prototype, not a validated real-world driving safety system. All verification in Stage 2B was performed **offline** with **zero AWS deployments and zero live Amazon Polly calls**.

---

## Part A — Technical Verification Report

### 1. Git Synchronization Results & Current Commit
- Pre-sync checks on `feat/infra-aws`:
  - `git -c http.sslBackend=openssl fetch origin` succeeded cleanly (`refs/heads/dev` -> `162bc72`, `refs/heads/feat/voice-polly` -> `56e8546`, `refs/heads/main` -> `02362c6`).
  - `git merge-base --is-ancestor HEAD origin/dev` exited `0`; `HEAD..origin/dev` added 10 files exclusively inside `backend/voice/` (`975` insertions); zero tracked modifications and zero conflicts with `infra/`.
- Approved command executed: `git merge --ff-only origin/dev` -> **Fast-forward `02362c6..162bc72` (`merge_exit=0`)**.
- Current branch & commit: `feat/infra-aws` at `162bc72 Merge pull request #1 from saisushwanth17-dot/feat/voice-polly`.
- `Test-Path backend/voice/handler.py`: `True` (7,133 bytes). All Stage 0, Stage 1, and Stage 2 `infra/` files were preserved untouched.

### 2. Environment Verification Results
- `aws --version`: `aws-cli/2.44.2 Python/3.14.10 Windows/10 exe/AMD64`
- `sam --version`: `SAM CLI, version 1.175.0`
- `py -3.11 --version`: `Python 3.11.9` (`C:\Users\Kesanadhini\AppData\Local\Programs\Python\Python311\python.exe`)
- Note: Local `Python 3.11.9` contains only `pip` and `setuptools` (no `boto3`). `boto3 1.44.23`, `pytest 9.1.1`, `PyYAML 6.0.3`, and `uv 0.13.17` reside in `C:\Users\Kesanadhini\AppData\Local\Microsoft\WindowsApps\python.exe` (Python 3.13.14).

### 3. `samconfig.toml` Git Tracking Analysis
- `git check-ignore -v infra/samconfig.toml` -> `.gitignore:21:samconfig.toml	infra/samconfig.toml`
- `git status --short --ignored infra` shows `!! infra/samconfig.toml` (alongside `!! infra/tests/__pycache__/`).
- Inspection confirmed `infra/samconfig.toml` contains **zero** credentials, secrets, or 12-digit AWS account IDs—only reusable project defaults (`stack_name = "zerovis"`, `region = "ap-south-1"`, `use_container = false`, `capabilities = "CAPABILITY_IAM"`, `resolve_s3 = true`, `confirm_changeset = true`).
- **Safe Recommendation (No `.gitignore` edit made without approval):**
  - **Option A (Recommended):** Commit a tracked `infra/samconfig.example.toml` for teammates to copy locally, keeping `samconfig.toml` gitignored so future `sam deploy --guided` runs never accidentally commit personal S3 bucket names or deploy overrides.
  - **Option B:** Add `!infra/samconfig.toml` below `samconfig.toml` in root `.gitignore` after team review, and avoid running `sam deploy --guided` with `save_params=true` overwriting it with account-specific fields.

### 4. Infrastructure Review & Fixes Applied
Reviewed `infra/template.yaml`, `infra/samconfig.toml`, `infra/statemachine/fog_escalation.asl.json`, `infra/tests/test_infra_offline.py`, `STAGE_2_IMPLEMENTATION_REPORT.md`, and `STAGE_2_UNDERSTANDING_GUIDE.md`:
- **Fix Applied in [fog_escalation.asl.json](file:///D:/winter-hacks-fog-mesh/infra/statemachine/fog_escalation.asl.json):** Split the `EvaluateSeverity` validation `Choice` into two sequential rules—checking `IsPresent: false` across all 8 locked fields *before* evaluating `Not` + `IsString` / `IsNumeric`. Reason: in AWS Step Functions ASL, evaluating `IsString`/`IsNumeric` inside an `Or` rule on a missing JSONPath key raises `States.Runtime` instead of routing cleanly to `InvalidEscalationInput`.
- **Verified Clean in `infra/template.yaml`:** Key-only `AttributeDefinitions`, `PAY_PER_REQUEST`, `600s` `expiresAt` TTL, HTTP API v2 managed CORS + stage throttling (no redundant `OPTIONS` route), `VoiceAlertFunction` (`CodeUri: ../backend/voice/`, `Handler: handler.lambda_handler`, `Runtime: python3.11`, `MemorySize: 256`, `Timeout: 10`, `MOCK_POLLY: !Ref MockPolly` defaulting `"false"`, no `AWS_REGION`, `polly:SynthesizeSpeech` on `*`), matching `VoiceAlertLogGroup` (`RetentionInDays: 14`), acyclic resource graph, and valid `Outputs` (`ApiBaseUrl` without fabricating `StateMachineArn`).

### 5. Actual SAM Validation & Offline Test Outputs
- `sam validate --template-file infra/template.yaml --region ap-south-1` -> `D:\winter-hacks-fog-mesh\infra\template.yaml is a valid SAM Template` (`exit 0`).
- `sam validate --lint --template-file infra/template.yaml --region ap-south-1` -> `D:\winter-hacks-fog-mesh\infra\template.yaml is a valid SAM Template` (`exit 0`).
- `& "C:\Users\Kesanadhini\AppData\Local\Microsoft\WindowsApps\python.exe" -m pytest infra/tests -v` -> `7 passed in 1.16s` (`exit 0`).

### 6. Actual SAM Build Outputs & Artifact Inspection
- Command: `sam build --template-file infra/template.yaml` (no Docker):
  - `Building codeuri: D:\winter-hacks-fog-mesh\backend\voice runtime: python3.11 architecture: x86_64 functions: VoiceAlertFunction`
  - `Running PythonPipBuilder:ResolveDependencies`
  - `Running PythonPipBuilder:CopySource`
  - `Build Succeeded` (`exit 0`)
- Inspected `.aws-sam\build\VoiceAlertFunction\`:
  - Contains `handler.py` (`7133` bytes), `polly_service.py` (`6812` bytes), `templates.py` (`6003` bytes), `requirements.txt` (`152` bytes), `__init__.py` (`64` bytes), `local_preview.py`, `requirements-dev.txt`, and `tests/`.
  - `py -3.11 -m py_compile` on `handler.py`, `polly_service.py`, and `templates.py` succeeded (`exit 0`).
- Inspected `.aws-sam\build\template.yaml`:
  - `VoiceAlertFunction` has `CodeUri: VoiceAlertFunction`, `Handler: handler.lambda_handler`, `Runtime: python3.11`, `MOCK_POLLY: Ref: MockPolly`.
- **Scope Caveat:** This is a **partial voice-only build**, NOT a complete 4-Lambda build, because Member 2's 3 Lambdas are not implemented yet.

### 7. Offline Voice Lambda Smoke-Test Results (`MOCK_POLLY=true`)
- **Python 3.11 Local Import Limitation:** Importing the built `.aws-sam\build\VoiceAlertFunction\handler.py` in local `py -3.11` raises `ModuleNotFoundError: No module named 'boto3'` because `boto3` is only pre-installed inside the AWS Lambda cloud runtime (not in local `py -3.11`). *Manual remediation if Python 3.11 local execution is desired later:* `py -3.11 -m pip install -r backend/voice/requirements-dev.txt`.
- **Smoke Test Using Existing Local Python 3.13 (`boto3 1.44.23`) with Temporary `MOCK_POLLY=true`:**
  - Valid synthetic HTTP API v2 `POST /voice/alert` (`yamuna-expressway`, `ttnf2g`, `PILEUP_RISK`, `hi-IN`, `400`, `25`):
    - Status: `200`
    - Keys: `['alertText', 'audioBase64', 'cached', 'language', 'latencyMs', 'mimeType', 'voiceId']`
    - Values: `language='hi-IN'`, `voiceId='Kajal'`, `mimeType='audio/mpeg'`, `cached=False`, `audioBytes=1090`, `mp3HeaderOk=True` (`ID3` header verified)
    - Structured JSON log emitted: `voice_alert_synthesized`
  - Invalid payload (`missing geohash, language, distanceMeters, recommendedSpeedKmph`):
    - Status: `400`, Body: `{"error": "Missing required fields: geohash, language, distanceMeters, recommendedSpeedKmph"}`, JSON log emitted: `validation_error`
  - `OPTIONS` preflight event:
    - Status: `200`, Body: `{"ok": true}`
- `infra/template.yaml` live default `MockPolly: "false"` was **not** modified.

### 8. Remaining Member 2, Member 4, Concurrency & Deployment Blockers
- **Member 2 (`backend/consensus/`, `backend/shared/`, `backend/local_dev/`):** Still `.gitkeep` only on `origin/dev`; no `feat/consensus-engine` branch exists. Exact handler names, `CodeUri` (`../backend/`), env vars, `/reset` schema & auth, and `stateVersion`/`resetGeneration` contract remain pending.
- **Member 4 (`frontend/`):** Still `.gitkeep` only on `origin/dev`; no `feat/simulator-hud` branch exists. Amplify build config & deployment branch remain pending.
- **Step Functions (`fog_escalation.asl.json`):** Statically valid JSON & structurally tested in `pytest`, **not** AWS service-validated, and intentionally excluded from `infra/template.yaml` until Member 2 approves `stateVersion` + `resetGeneration`.
- **AWS Account & Guardrails:** Shared `ap-south-1` AWS account, temporary/scoped deployment identity, and `$5` AWS Budget alarm (notification only, not a hard limit) remain pending before Stage 3 deployment.

---

## Part B — Beginner-Friendly Stage 2B Guide

1. **What Fast-Forward Synchronization Did:**  
   Think of `origin/dev` as the team's shared notebook. Your branch (`feat/infra-aws`) was still on page 1, while Member 3 had already written page 2 (`backend/voice/`) on `origin/dev`. Running `git merge --ff-only origin/dev` cleanly moved your bookmark forward to page 2 without creating messy merge commits or touching your `infra/` drafts.
2. **Why Member 3's Code Was Required Locally:**  
   `infra/template.yaml` points `VoiceAlertFunction` to `../backend/voice/`. Before Stage 2B, `backend/voice/` only existed on GitHub (`origin/dev`), not on your laptop—so `sam build` couldn't package code that wasn't on disk yet!
3. **How SAM Packages Lambda Functions:**  
   When you run `sam build`, SAM reads `infra/template.yaml`, locates Python 3.11 on your machine, copies `../backend/voice/` into `.aws-sam/build/VoiceAlertFunction/`, checks `requirements.txt` (empty here, so zero extra downloads), and produces a cloud-ready `.aws-sam/build/template.yaml`.
4. **What the Build Artifacts Contain:**  
   `.aws-sam/build/VoiceAlertFunction/` holds the exact Python files Lambda will run (`handler.py`, `polly_service.py`, `templates.py`), while `.aws-sam/build/template.yaml` rewrites `CodeUri` from `../backend/voice/` to the built `VoiceAlertFunction` folder.
5. **What Successful Validation (`sam validate --lint` + `pytest`) Proves:**  
   It proves your YAML syntax, CloudFormation resource names, DynamoDB keys, CORS rules, IAM permissions, ASL JSON transitions, and dependency order have **no structural mistakes**. It does **not** prove AWS Step Functions or AWS IAM will accept everything at runtime in the cloud.
6. **What Successful `sam build` Proves:**  
   It proves Python 3.11 is discoverable by SAM without Docker, `VoiceAlertFunction`'s `CodeUri` exists locally, and SAM can cleanly assemble a deployable Lambda artifact on Windows. It does **not** mean the whole 4-Lambda app is built (Member 2's 3 Lambdas aren't written yet).
7. **What Offline Mock Testing Proves:**  
   Running `handler.lambda_handler` with `MOCK_POLLY=true` proves the request parser, validation rules, error codes (`400`), HTTP API v2 event format, Base64 MP3 response keys, and JSON logs all work end-to-end in Python. It does **not** test real Amazon Polly voice generation or AWS IAM permissions.
8. **What Still Requires Live AWS Testing:**  
   Real `sam deploy` to `ap-south-1`, live `polly:SynthesizeSpeech` (`Kajal`/`Aditi`) audio generation, live API Gateway CORS preflight from a browser, live DynamoDB writes/queries/TTL, live Step Functions execution graphs & `ConditionalCheckFailedException` handling, and CloudWatch Logs/Metrics delivery.
9. **How You Can Explain Your Stage 2B Work to Judges:**  
   > *"Before wiring our remaining services, I verified our Infrastructure-as-Code pipeline end-to-end offline using AWS SAM without Docker: `sam validate --lint` passed cleanly, our automated `pytest` architecture suite verified zero circular CloudFormation dependencies and strict ASL error handling, and `sam build` packaged Member 3's Python 3.11 Polly voice Lambda (`handler.lambda_handler`) and passed HTTP API v2 smoke tests—while keeping unfinished consensus Lambdas and Step Functions safely gated behind an atomic `stateVersion` concurrency contract."*
