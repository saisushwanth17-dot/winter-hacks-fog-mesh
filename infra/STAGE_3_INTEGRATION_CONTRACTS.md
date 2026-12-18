# ZeroVis — Stage 3 Verified Backend Integration Contracts (`infra/`)

**Project:** ZeroVis (Winter Hacks 2026 — Team Impact Titans)  
**Branch:** `feat/infra-aws` (`a6afcfa`) | **Owned Directory:** `infra/` | **Region:** `ap-south-1`

> **Truthfulness & Scope Note:** Member 3's code (`backend/voice/`) is merged on `origin/dev` (`a6afcfa`) and synced into the local working tree. Member 2's code (`backend/consensus/`, `backend/shared/`, `backend/local_dev/`) exists only on the unmerged remote branch `origin/feat/consensus-engine` (`89defc4`) and was inspected read-only via `git show`—it is **not** merged into `dev` or `feat/infra-aws`.

---

## 1. Source Commits Inspected

| Component | Source Branch | Verified Commit | Merged into `origin/dev`? | Local Working Tree? |
|---|---|---|---|---|
| Member 3 Voice (`backend/voice/`) | `origin/dev` (`feat/voice-polly` + `feat/voice-stretch-agent`) | `a6afcfa` (core unchanged since `56e8546`) | **Yes** (`voice_in_dev_exit=0`) | **Yes** (fast-forwarded) |
| Member 2 Consensus (`backend/consensus/`, `backend/shared/`, `backend/local_dev/`) | `origin/feat/consensus-engine` | `89defc4` | **No** (`consensus_in_dev_exit=1`) | **No** |
| Member 4 Frontend (`frontend/`) | N/A | None (`.gitkeep` only) | **No** | **No** |

---

## 2. Verified Source-Code Contracts (17-Point Matrix)

### A. Member 3 Voice Lambda (`backend/voice/` — Commit `a6afcfa`)
1. **Handler Entrypoint:** `handler.lambda_handler` in `backend/voice/handler.py` *(core unchanged since Stage 2B; `stretch_handler.py` is isolated for Phase 2 and intentionally not wired in Phase 1)*.
2. **CodeUri:** `../backend/voice/` (self-contained).
3. **Shared Module Imports:** None (`polly_service`, `templates` only).
4. **Python Dependencies:** `backend/voice/requirements.txt` contains comments only (uses Lambda runtime `boto3`). `requirements-stretch.txt` (`strands-agents`) is isolated from `requirements.txt`.
5. **Environment Variables Read:** `MOCK_POLLY` (truthy `1/true/yes/on`; `"false"` disables mock), `AWS_REGION` (automatically injected by Lambda; defaults to `"ap-south-1"` if unset locally).
6. **DynamoDB Usage:** None.
7. **Step Functions Usage:** None.
8. **HTTP API v2 Compatibility:** `_extract_method` reads `requestContext.http.method` (v2) or `httpMethod` (v1); `_parse_body` handles `dict`, `str`, and `isBase64Encoded`.
9. **Request / Response Schema:** Matches Section 4 verbatim (`corridorId`, `geohash`, `state`, `language`, `distanceMeters`, `recommendedSpeedKmph` -> `language`, `voiceId`, `alertText`, `audioBase64`, `mimeType`, `cached`, `latencyMs`).
10. **Error Format & CORS:** `400` / `500` JSON `{"error": ...}` with `Access-Control-Allow-Origin: *` and `OPTIONS` fallback.

### B. Member 2 Consensus Backend (`origin/feat/consensus-engine` — Commit `89defc4`, Unmerged)
1. **Lambda Handler Entrypoints (`backend/consensus/handler.py`):**
   - `telemetry_handler` (`POST /telemetry`)
   - `get_state_handler` (`GET /corridor/{corridorId}/state`)
   - `reset_corridor_handler` (`POST /corridor/{corridorId}/reset`)
   - `lambda_handler` (unified router dispatching by method + path suffix `/telemetry`, `/state`, `/reset`)
2. **CodeUri & Shared Module Import Compatibility Issue (CRITICAL):**
   - `backend/consensus/handler.py`, `decay.py`, and `geohash.py` use:
     ```python
     try:
         from backend.consensus... import ...
         from backend.shared... import ...
     except ImportError:
         from decay import ...
         from shared.constants import ...
     ```
   - **Compatibility Bug if using `CodeUri: ../backend/` + `Handler: consensus.handler.*`:** In AWS Lambda (`/var/task`), `backend/` is the package root, so `from backend.shared...` raises `ModuleNotFoundError: No module named 'backend'`, AND the `except ImportError:` block tries `from decay import ...` which ALSO raises `ModuleNotFoundError: No module named 'decay'` because `/var/task/consensus` is not on `sys.path`!
   - **Clean Solutions (Pending M2 Agreement):**
     - *Option A (Zero M2 code change):* Package `backend/shared/` as a SAM Lambda Layer (`python/shared/...`) and keep `CodeUri: ../backend/consensus/` with `Handler: handler.telemetry_handler`, OR set `PYTHONPATH=/var/task:/var/task/consensus` with `CodeUri: ../backend/` (plus `.samignore` to exclude `local_dev/` and `voice/`).
     - *Option B (1-line M2 import adjustment):* Add `from consensus.decay ...` / `from consensus.geohash ...` inside `except ImportError:` when using `CodeUri: ../backend/`.
3. **Python Dependencies (`backend/consensus/requirements.txt`):** Comments only (pure Python 3.11 + Lambda-provided `boto3`; zero C extensions). Root `requirements-dev.txt` lists `fastapi>=0.115.0`, `uvicorn>=0.32.0`, `pytest>=8.0.0`, `httpx>=0.27.0`, `boto3>=1.34.0`.
4. **Environment Variable Names Read by Member 2 (CRITICAL UPDATE):**
   - **`TELEMETRY_TABLE_NAME`** (default `"FogTelemetryEvents"`)
   - **`SEGMENT_TABLE_NAME`** (default `"CorridorSegmentState"`) — **Note:** Member 2 used `SEGMENT_TABLE_NAME`, NOT `CORRIDOR_STATE_TABLE_NAME`!
   - **`STATE_MACHINE_ARN`** (optional; skipped if blank)
   - *Note:* Member 2 hardcodes `TTL_SEC = 600` from `shared/constants.py` and `logging.INFO`, so `TELEMETRY_TTL_SECONDS` and `LOG_LEVEL` are not currently read by `handler.py`.
5. **DynamoDB Schemas & Operations Used:**
   - `FogTelemetryEvents`: `PK = CORRIDOR#<corridorId>#GH#<geohash>`, `SK = TS#<timestampMs>#VEH#<vehicleId>`, `expiresAt = int(now_ms // 1000) + 600` (epoch seconds). Operations:
     - `telemetry_handler`: `PutItem`, paginated `Query` (`_query_all` with `LastEvaluatedKey`).
     - `reset_corridor_handler`: paginated `Query` + `batch_writer` `BatchWriteItem` (`DeleteRequest`).
   - `CorridorSegmentState`: `PK = CORRIDOR#<corridorId>`, `SK = GH#<geohash>`. Operations:
     - `telemetry_handler`: `GetItem`, **unconditional `PutItem`**.
     - `get_state_handler`: paginated `Query` (`_query_all`).
     - `reset_corridor_handler`: paginated `Query` + `batch_writer` `BatchWriteItem`.
6. **Step Functions Invocation (`telemetry_handler`):**
   - Invokes `boto3.client("stepfunctions").start_execution(stateMachineArn=..., input=json.dumps(...))` only when `state_changed and state_machine_arn`.
   - Passes exact 8 locked fields from `StepFunctionPayload`: `corridorId`, `geohash`, `previousState`, `newState`, `consensusScore`, `activeVehicles`, `recommendedSpeedKmph`, `timestampMs`.
7. **API Request/Response & Contract Notes:**
   - `POST /telemetry`, `GET /corridor/{corridorId}/state`: Match Section 4 locked JSON contracts.
   - `POST /corridor/{corridorId}/reset`: Returns `{"reset": true, "corridorId": ..., "deletedTelemetryCount": ..., "deletedSegmentCount": ...}` (`ResetCorridorResponse`, extending unspecified Section 4 reset response).
   - `POST /telemetry` uses server `now_ms` for `lastUpdatedMs` and sliding-window evaluation (`WINDOW_SEC = 180` enforced in `decay.py`), while `SK` uses `req.timestampMs`.
   - `500` responses include `str(exc)` in JSON body (`{"error": f"Internal server error: {exc}"}`).
8. **CORS & HTTP API v2 Compatibility:** `_extract_method` / `_extract_path` / `_extract_corridor_id` / `_parse_body` support HTTP API v2 (`rawPath`, `pathParameters`, `requestContext.http.method`, `isBase64Encoded`), plus `OPTIONS` fallback and `Access-Control-Allow-Origin: *`.

---

## 3. Critical Concurrency, State Ownership & Security Issues (Blocking Full Integration)

### Issue 1 — Missing Concurrency Protection & Unsafe `PutItem` (`telemetry_handler`)
- **Verified Finding in `89defc4`:** `telemetry_handler` reads `segment_table.get_item`, calls `stepfunctions.start_execution` **before** persisting the segment state, and then executes an **unconditional `segment_table.put_item(...)`**.
- **Missing Controls:** No `stateVersion`, no `resetGeneration`, no `ConditionExpression`, no optimistic locking retry, and no idempotent execution name on `start_execution`.
- **Exact Race Conditions:**
  1. Two concurrent pings for the same GeoHash can both read `previousState = CLEAR`, both fire `start_execution`, and overwrite each other unconditionally.
  2. If `start_execution` succeeds and `segment_table.put_item` fails, Step Functions runs an escalation that DynamoDB never recorded.
  3. An older Step Functions `UpdateCorridorState` execution (with only `lastUpdatedMs <= :ts`) cannot distinguish same-millisecond updates or delete-and-recreate reset cycles.
- **Required Changes:**
  - *Member 2 (App):* Persist segment state **before** or conditionally with `stateVersion` + `resetGeneration` (`ConditionExpression`), catch `ConditionalCheckFailedException` with bounded retry, and pass `stateVersion`/`resetGeneration` (proposed contract extension) or handle atomic version transitions safely.
  - *Member 1 (Infra):* Keep `FogEscalationStateMachine` **excluded** from deployable `infra/template.yaml` until Member 2 implements conditional `stateVersion` + `resetGeneration` protection.

### Issue 2 — Unauthenticated & Unallowlisted Destructive Reset (`reset_corridor_handler`)
- **Verified Finding in `89defc4`:** `reset_corridor_handler` accepts any `corridorId` with **zero authentication/authorization** and **zero simulation corridor allowlist**.
- **Orphan Risk:** Only deletes `FogTelemetryEvents` partitions whose `<geohash>` exists in `CorridorSegmentState`; orphaned telemetry partitions without a segment record remain until 600s TTL.
- **Required Changes:**
  - *Member 2 (App) / Team:* Restrict `corridorId` to allowlisted simulation corridors (`CORRIDOR_NAMES` keys) and implement a shared authorization check (e.g., API key / signed demo reset token header validated in handler or API Gateway Lambda Authorizer, since Cognito is excluded).
  - *Member 1 (Infra):* Keep `CorridorResetFunction` and `POST /corridor/{corridorId}/reset` **excluded** from deployable `infra/template.yaml` until authorization is implemented and `feat/consensus-engine` is merged into `dev`.

### Issue 3 — Unmerged Feature Branch (`origin/feat/consensus-engine`)
- `origin/feat/consensus-engine` (`89defc4`) is not merged into `origin/dev` (`a6afcfa`). Per Stage 3 rules, `feat/infra-aws` must not merge an unreviewed feature branch directly.

---

## 4. Concise Action Message for Member 2

> **Hi Member 2 — reviewed `feat/consensus-engine` (`89defc4`) for AWS SAM integration! Great work on GeoHash, time-decay, and tests. Before I wire your 3 Lambdas + Step Functions into `infra/template.yaml` and merge to `dev`, please fix/confirm 4 items:**
> 1. **Merge to `dev`:** Open & merge PR from `feat/consensus-engine` -> `dev` once ready.
> 2. **Lambda Import Path (`CodeUri`):** In `handler.py`/`decay.py`/`geohash.py`, `except ImportError:` uses `from decay import ...` and `from shared.constants import ...`, which fails if `CodeUri: ../backend/` and `Handler: consensus.handler.*` unless `/var/task/consensus` is on `sys.path` or we use a `shared` Lambda Layer with `CodeUri: ../backend/consensus/`. Let's align on one approach.
> 3. **Concurrency (`stateVersion` + `resetGeneration`):** Replace the unconditional `segment_table.put_item` in `telemetry_handler` with conditional optimistic locking (`stateVersion` + `resetGeneration`) and call `start_execution` only after the conditional write succeeds so Step Functions `UpdateCorridorState` cannot regress or resurrect reset state.
> 4. **Reset Endpoint Auth & Allowlist:** `reset_corridor_handler` is currently unauthenticated and accepts any `corridorId`. Please restrict it to simulation `CORRIDOR_NAMES` and add an authorization check (e.g., `X-Demo-Reset-Token` header or API Gateway authorizer) so I can safely expose `POST /corridor/{corridorId}/reset`.
> *(Also confirmed your env var names: `TELEMETRY_TABLE_NAME`, `SEGMENT_TABLE_NAME`, `STATE_MACHINE_ARN` — I will match `SEGMENT_TABLE_NAME` in `template.yaml`.)*
