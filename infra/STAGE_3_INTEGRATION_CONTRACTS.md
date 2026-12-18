# ZeroVis — Stage 3 / 3B Verified Backend Integration Contracts (`infra/`)

**Project:** ZeroVis (Winter Hacks 2026 — Team Impact Titans)  
**Branch:** `feat/infra-aws` (`ff8a288`) | **Owned Directory:** `infra/` | **Region:** `ap-south-1`

> **Stage 3B Update:** `origin/dev` moved to `dc83c22` (PR #3 merging `feat/consensus-engine` @ `89defc4`) and was safely merged into `feat/infra-aws` at `ff8a288`. Blocker 1 (Git merge) and Blocker 2 (Lambda import resolution via `PYTHONPATH`) are resolved; Blockers 3, 4, and 5 remain unresolved in Member 2's code (`89defc4`).

---

## 1. Source Commits Verified Locally

| Component | Source Branch | Verified Commit | Merged into `origin/dev`? | Local Working Tree? |
|---|---|---|---|---|
| Member 3 Voice (`backend/voice/`) | `origin/dev` (`feat/voice-polly` + `feat/voice-stretch-agent`) | `a6afcfa` (core `56e8546`, stretch `8143bf9`) | **Yes** | **Yes** |
| Member 2 Consensus (`backend/consensus/`, `backend/shared/`, `backend/local_dev/`) | `origin/dev` (`feat/consensus-engine`) | `dc83c22` (`89defc4`) | **Yes** (PR #3) | **Yes** (merged at `ff8a288`) |
| Member 4 Frontend (`frontend/`) | N/A | None (`.gitkeep` only) | **No** | **No** |

---

## 2. Stage 3 Blocker Verification Matrix

| # | Previous Issue | Previous Behavior | Current Behavior (`dc83c22` / `ff8a288`) | File & Line References | Status | Required Next Action |
|---|---|---|---|---|---|---|
| 1 | Git integration | `feat/consensus-engine` (`89defc4`) unmerged into `dev` | Merged into `origin/dev` via PR #3 (`dc83c22`) and merged into `feat/infra-aws` (`ff8a288`) | Git history `dc83c22`, `ff8a288` | **Resolved** | None |
| 2 | Lambda packaging imports | `from decay import ...` & `from shared...` failed under `CodeUri: ../backend/` without `/var/task/consensus` on `sys.path` | Configured `CodeUri: ../backend/` + `PYTHONPATH: /var/task:/var/task/consensus:/var/runtime`; verified via `sam build` + Python 3.11 built-package import & smoke tests | [template.yaml](file:///D:/winter-hacks-fog-mesh/infra/template.yaml), `backend/consensus/handler.py:16-55` | **Resolved (Infra)** | None (`CodeUri: ../backend/` works cleanly with `PYTHONPATH`) |
| 3 | State concurrency (`stateVersion` / `resetGeneration`) | `telemetry_handler` called `start_execution` before unconditional `put_item` | Unchanged on `89defc4`: still calls `start_execution` before unconditional `segment_table.put_item(...)`, no `stateVersion` or `resetGeneration` | `backend/consensus/handler.py:233-284` | **Unresolved** | Member 2 must add atomic `stateVersion` + `resetGeneration` conditional writes; `FogEscalationStateMachine` stays excluded from `template.yaml` |
| 4 | Reset endpoint security | `reset_corridor_handler` had zero auth & zero corridor allowlist | Unchanged on `89defc4`: accepts any `corridorId` without auth or allowlist | `backend/consensus/handler.py:389-447` | **Unresolved** | Member 2 must add auth + allowlist; `CorridorResetFunction` stays excluded from `template.yaml` |
| 5 | Internal error leakage | 500 responses returned `f"Internal server error: {exc}"` | Unchanged on `89defc4`: still exposes `str(exc)` on 500 | `backend/consensus/handler.py:319, 386, 446` | **Unresolved** | Member 2 should return generic 500 message and log exception server-side |

---

## 3. Verified Lambda & Route Matrix

| Function | Route | Handler | CodeUri | Env Vars | Status in `infra/template.yaml` |
|---|---|---|---|---|---|
| `TelemetryFunction` | `POST /telemetry` | `consensus.handler.telemetry_handler` | `../backend/` | `TELEMETRY_TABLE_NAME`, `SEGMENT_TABLE_NAME`, `PYTHONPATH` *(no `STATE_MACHINE_ARN`)* | **Integrated & Built** |
| `CorridorStateFunction` | `GET /corridor/{corridorId}/state` | `consensus.handler.get_state_handler` | `../backend/` | `SEGMENT_TABLE_NAME`, `PYTHONPATH` | **Integrated & Built** |
| `VoiceAlertFunction` | `POST /voice/alert` | `handler.lambda_handler` | `../backend/voice/` | `MOCK_POLLY` | **Integrated & Built** |
| `CorridorResetFunction` | `POST /corridor/{corridorId}/reset` | `consensus.handler.reset_corridor_handler` | N/A | N/A | **Excluded (Blocked on Authz + Allowlist)** |
| `FogEscalationStateMachine` | Async (`StartExecution`) | ASL (`fog_escalation.asl.json`) | N/A | N/A | **Excluded (Blocked on `stateVersion`/`resetGeneration`)** |

---

## 4. Concise Action Message for Member 2 (Remaining Fixes Only)

> **Hi Member 2 — `feat/consensus-engine` (`89defc4`) is now merged into `dev`, and I integrated `TelemetryFunction` (`POST /telemetry`) and `CorridorStateFunction` (`GET /corridor/{corridorId}/state`) into `infra/template.yaml` (resolved packaging via `PYTHONPATH`, all 7 consensus tests + `sam build` pass!). Three blockers remain in `backend/consensus/handler.py` before I can wire `CorridorResetFunction` and `FogEscalationStateMachine`:**
> 1. **Concurrency (`telemetry_handler`, lines 233–284):** Add `stateVersion` + `resetGeneration` conditional writes (`ConditionExpression`) on `CorridorSegmentState`, and only call `start_execution` after the conditional write succeeds.
> 2. **Reset Auth & Allowlist (`reset_corridor_handler`, lines 389–447):** Restrict `corridorId` to allowlisted simulation corridors (`CORRIDOR_NAMES`) and enforce an authorization check (e.g., `X-Demo-Reset-Token` header or API Gateway authorizer) so `/reset` isn't publicly abusable.
> 3. **500 Error Hygiene (lines 319, 386, 446):** Return a generic error message in HTTP 500 responses instead of `str(exc)` (keep full stack trace in CloudWatch logs only).
