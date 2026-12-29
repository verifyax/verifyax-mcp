---
name: verifyax-api
description: Drive the VerifyAX agent evaluation platform programmatically through its REST API — register AI agents (A2A, REST/API, Direct Line, MCP), generate test scenarios with skill tags, trigger simulation runs against them, poll async jobs, and fetch evaluation results. Use this skill whenever the user mentions VerifyAX, the verifyax.com console, or wants to evaluate, benchmark, simulate, or test an AI agent against scenarios via API — even if they don't explicitly say "VerifyAX API". Also use when the user references endpoints under console.verifyax.com, asks how to script agent evals, wants to chain register-agent → run-simulation → fetch-results, or needs help interpreting VerifyAX job statuses, scenario tags, or credit estimates. This skill is best when writing or running code against the API; for no-code conversational workflows, the verifyax-mcp plugin (the @verifyax/mcp-server MCP server) exposes the same capabilities as native tools Claude can call directly.
---

# VerifyAX API Skill

Use this skill to interact with the VerifyAX platform API programmatically — register agents, create scenarios, trigger simulation runs, poll jobs, and fetch evaluation results.

> Mirrors the canonical SKILL.md in the verifyax-plugins repo. When the live API changes, update this file first, then the SDK, then the MCP server.

## Base URL & Authentication

All public endpoints live under the gateway `/api/v1` prefix (e.g. `https://console.verifyax.com/api/v1`; on other deployments use that origin's `/api/v1`). Every request needs a Bearer token:

```
Authorization: Bearer <api-key>           // keys look like sk-ver-api-...
Content-Type: application/json            // required on POST/PUT/PATCH with a body
X-Request-Id: <client-correlation-id>     // optional; accepted but not echoed or forwarded
```

The API key encodes tenant context — never send `organization_uuid`, `workspace_uuid`, or `user_uuid` on requests; the gateway injects them from your key and **overwrites** any client-supplied values. To target a different workspace, authenticate with a different key. Get keys from **Settings > API Keys** (workspace Editor/Admin can create; Admin can revoke). The full secret is shown only once at creation — it cannot be re-fetched.

## Core Concepts

- **Agent** — registered AI endpoint (A2A, REST/API, Direct Line, or MCP). Workspace-scoped.
- **Scenario** — test environment (multi-agent `info_exchange` or 1-to-1 `interview`). Tagged with skill tags.
- **Simulation run** — single execution of an agent against a scenario. Produces a transcript.
- **Evaluation** — scores a completed run against scenario ground truth.
- **Job** — async handle for long-running operations (scenario creation, simulation, evaluation). Lifecycle: `PENDING → PROCESSING → COMPLETED | FAILED | CANCELLED`.

Pipeline: Register Agent → Create Scenario → Trigger Simulation → Evaluate → Fetch Results.

## Conventions

- All resource IDs are in the `uuid` field of response objects. Path params use a prefixed name (e.g. `{scenario_uuid}`, `{agent_uuid}`) — supply the `uuid` value from the corresponding response.
- Timestamps are ISO 8601 UTC with trailing `Z` (e.g. `2026-04-22T09:05:43Z`). Resources with lifecycle carry `created_at`/`updated_at`.
- Lifecycle status enums are **UPPERCASE** (`PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`, `CANCELLED`); generation inputs like `scenario_type` are lowercase snake_case. `agent_type` values include `A2A`, `API`, `DIRECTLINE`, `EXTENSION`, `MCP`.
- **Treat enum sets as open and tolerate unknown response fields** — new enum values and new top-level keys ship without a version bump. Handle an unrecognised status as "not yet terminal" rather than asserting the set is closed.
- List endpoints return plain JSON arrays (no envelope). Paginate with `limit` (default 100, max 1000; `1 ≤ limit ≤ 1000`) and `offset`. Ordering is stable within one call but not across calls.
- **Gateway reporting routes** return mixed shapes: `GET /v1/billing/balance` is flat `{ credits_remaining, … }`; `GET /v1/simulations/{id}/evaluation` and `GET /v1/logs` return `{ success, data, … }`. Read the evaluation from `response.data`, not the top level. Verifyax-proxied routes (agents, scenarios, jobs, most simulations) return resource bodies directly unless noted.
- Filters combine with AND. Omit a param to leave that dimension unfiltered.
- **Request bodies:** unknown keys are generally ignored on most endpoints. **Exceptions:** `POST /v1/scenarios/generate` and `POST /v1/scenarios/generate-from-qna` forward **only documented public fields** — internal engine/model/DAG knobs are **stripped at the gateway** before verifyax-api sees the body.
- **Error bodies: the HTTP status code is the source of truth** — read it from the status line, not the body. There is **no `statusCode` field** in error bodies except on gateway rate-limit responses. Body shape varies by origin: gateway errors return `message`; gateway proxy/transport failures return `detail`; underlying-API errors usually carry `detail` (sometimes `error` + `message`); rate-limit responses carry `error`, `message`, and `statusCode`. Branch on the status code; for logging, read whichever of `message` / `detail` / `error` is present.

### Rate limiting

Per-workspace limit (default **300 requests/minute**, shared across all keys in the workspace). Every response carries `RateLimit-Limit`, `RateLimit-Remaining`, and `RateLimit-Reset` (seconds). A `429` adds `Retry-After` — honor it, otherwise use exponential backoff with jitter and pace polling loops well below the limit.

## Agents

### Register an agent
```
POST /v1/agents
{
  "name": "string (required)",        // if taken, server suffixes it: "My Agent (1)"
  "description": "string",
  "agent_url": "https://...",
  "agent_type": "A2A | API | DIRECTLINE | MCP",  // default A2A
  "agent_parameters": {
    "auth_method": "no-auth | bearer | cs | http-basic",   // default no-auth (A2A/API)
    "token": "string (min 10 chars, used by bearer/cs)",
    "basic_username": "string",
    "basic_password": "string",       // platform sends Authorization: Basic base64(user:pass)
    "directline": {                   // DIRECTLINE only — Copilot Studio
      "secret": "<direct-line-secret>",
      "region": "global | europe | india | unitedstates | asia | australia | northamerica"
    },
    "mcp": {                          // MCP only — remote MCP server via catalogue adapter
      "url": "https://mcp.example.com/mcp",
      "auth_method": "bearer | none",
      "token": "<pat-or-api-key>",
      "transport": "streamable-http | sse | auto",
      "enabled_tools": ["tool_name"]
    },
    "include_full_scenario": "always | never | first_only", // default never
    "include_message_history": false,
    "timeout": 45000,                 // ms, min 500, default 45000
    "default_output_modes": [],       // A2A output modes the agent should produce
    "agent_card_url": "https://...",  // A2A card override
    "agent_card_path": "/.well-known/agent-card.json"
  }
}
// Returns: agent object with uuid
```

A2A agents are reached over JSON-RPC over HTTPS (gRPC and HTTP+JSON A2A transports are not supported); streaming SSE from the agent is consumed internally and surfaced as a single completed turn.

**Copilot Studio (`DIRECTLINE`):** set `agent_url` from region — `global` → `https://directline.botframework.com`, `europe` → `https://europe.directline.botframework.com`, etc. Store the Direct Line secret in `agent_parameters.directline.secret`, not at the top level. Probe with flat `secret`/`region` on the test endpoint before registering.

**MCP (`MCP`):** set `agent_url` to the VerifyAX **catalogue MCP adapter** A2A endpoint; put your remote MCP server URL and credentials under `agent_parameters.mcp`. Private/reserved MCP URLs are rejected.

### List agents
```
GET /v1/agents?agent_type=A2A&limit=50&offset=0
```

### Get / update / delete
```
GET    /v1/agents/{agent_uuid}
PATCH  /v1/agents/{agent_uuid}   // send only changed fields
DELETE /v1/agents/{agent_uuid}
```

### Test connectivity (before registering)
```
POST /v1/agents/tests/agent-card          // fetch A2A agent card
{ "agent_url": "...", "agent_type": "A2A", "agent_parameters": {...} }

POST /v1/agents/tests/a2a-connection      // saved agent: returns at once (`testing_started`); poll `connection_check.phase` and `reach_failure`. Unsaved: card + message, then `save_and_retest`
{ "agent_url": "...", "agent_type": "A2A", "agent_parameters": {...}, "message": "Hello" }

POST /v1/agents/tests/a2a-message        // single A2A message probe (lighter than a2a-connection)
{ "agent_url": "...", "agent_type": "A2A", "message": "Ping" }

POST /v1/agents/tests/api-agent-test      // probe REST endpoint
{ "url": "...", "method": "GET", "headers": {}, "body": null, "timeout": 10 }  // timeout in seconds, default 10

POST /v1/agents/tests/api-agent-test-curl // run a curl agent turn
{ "curl": { "message": { "command": "curl -X GET '...'", "response_message_jsonpaths": ["$.message"] } }, "timeout": 10 }

POST /v1/agents/tests/api-agent-test-directline  // Copilot Studio probe (flat body)
{ "secret": "<direct-line-secret>", "region": "global", "message": "Hello", "timeout": 60 }
// Registration nests secret/region under agent_parameters.directline on POST /v1/agents

POST /v1/agents/tests/mcp-connection    // discover MCP tools + optional adapter agent-card probe
{ "mcp_url": "https://mcp.example.com/mcp", "auth_method": "bearer", "token": "...", "agent_url": "https://adapter.example.run.app" }
// Same values nest under agent_parameters.mcp when registering with agent_type MCP
// Does not send A2A probe messages or run mini scenarios.
```

## Scenarios

### Generate a scenario (async)
```
POST /v1/scenarios/generate
{
  "name": "string (required, workspace-unique)",
  "description": "string (optional)",
  "scenario_type": "info_exchange | interview",   // info_exchange is the default
  "context_prompt": "string",
  "tags": ["tag1", "tag2"],             // tag `name` from GET /api/v1/tags; max 5 info_exchange / 1 interview
                                        // required unless num_scenarios > 1, which uses tag_pool instead
  "tag_files": { "file_tag_name": "A brief for a marketing campaign" },
                                        // optional; short topic (max 120 chars) per file-tested tag
                                        // (requires_authored_file: true) you selected in tags / tag_pool / include_tags
  "num_scenarios": 1,                   // 1-50; >1 enables batch mode (requires batch fields)
  // batch-only fields:
  "tag_pool": ["tag1", ...],            // universe to draw from (each must allow your scenario_type)
  "include_tags": ["tag1"],             // must appear in every scenario; subset of tag_pool
  "total_tags": 3,                      // tags per scenario; same caps as `tags` (5 / 1)
  "max_tags_per_npc": 1                 // default 1; ignored for interview
}
// Returns 201 Created: { uuid (scenario id), job_uuid, batch_uuid, batch_scenario_uuids (batch mode only), ... }
// Only documented fields above are forwarded — do not send internal engine/model/DAG knobs.
// Poll job_uuid until COMPLETED before running simulations.
// Run-time timeout is set per run via POST /v1/engine/simulate/scenario (timeout_minutes), not on generate.
```

### Generate from inline Q&A (interview)
```
POST /v1/scenarios/generate-from-qna
{
  "name": "string (required)",
  "description": "string (optional)",
  "context_prompt": "string (optional)",
  "questions": [
    { "question": "...", "correct_answer": "...", "kind": "formal" }
  ]
}
// Returns 201 + job_uuid; same async scenario_creation polling as /scenarios/generate.
```

### List scenarios
```
GET /v1/scenarios?scenario_type=info_exchange&status=SUCCESS&limit=50&offset=0
// Scenario status: INIT | PROCESSING | SUCCESS | FAILED | CANCELLED
```

### Get / update / delete
```
GET    /v1/scenarios/{scenario_uuid}
PATCH  /v1/scenarios/{scenario_uuid}   // { name, description }
DELETE /v1/scenarios/{scenario_uuid}   // 409 if runs still reference it
```

### Copy / re-generate
```
POST /v1/scenarios/{scenario_uuid}/copy?new_name=...     // byte-copy
POST /v1/scenarios/{scenario_uuid}/generate-copy          // replay creation params → new variant (no body)
```

### Jobs tied to a scenario
```
GET /v1/scenarios/{scenario_uuid}/job
```

### Artifacts (the materialised scenario.json)
```
GET   /v1/scenarios/{scenario_uuid}/artifacts
PATCH /v1/scenarios/{scenario_uuid}/artifacts   // body = full scenario JSON document
```

### Validate scenario JSON before writing
```
POST /v1/validation/validate
{ "json": "<stringified JSON>", "schema": "scenario" }

GET /v1/validation/schema/scenario   // download the canonical JSON Schema
```

## Simulation Runs

### Trigger a run
```
POST /v1/engine/simulate/scenario
{
  // Exactly ONE of:
  "scenario_uuid": "...",
  "scenario_uuids": ["...", "..."],   // up to 50; linked run group; mutually exclusive with scenario_uuid

  "agent_uuid": "...",
  "evaluate_on_complete": true,    // default true; keep true for any batch that needs reports
  "num_runs": 1,                   // default 1; parallel repetitions (1-10)
  "timeout_minutes": 30            // optional 1-240; overrides scenario default for this run
}
// Returns: { job_uuid, simulation_uuid, evaluation_job_uuid, status ("dispatched"), message, simulation_uuids, run_group_uuid }
// When num_runs > 1 all UUIDs are in simulation_uuids, grouped by run_group_uuid.
// Gateway resolves URL/auth/connector from the registered agent_uuid.
```

### Estimate credits before triggering
```
POST /v1/engine/workspace-credit-preview
{
  "mode": "scenario_run",          // required; also "scenario_generation" to preview generation cost
  "scenario_uuid": "...",          // required for scenario_run
  "num_runs": 1,                   // 1-10; multiplies the per-run estimate
  "timeout_minutes": 30,           // optional; affects metered run credit estimate only
  "agent_uuid": "..."              // optional
}
// Returns: { balance, newRunEstimatedCredits, newRunEstimateMetadata, existingRuns, pendingCommittedTotal }
// Fixed-price orgs: newRunEstimatedCredits is exact (price book quote); metadata has pricing=fixed and quote_breakdown.
// Tag lines scale by testing depth: org Q&A banks, authored question banks, workflow steps, and catalogue test_plan tags use tag_question_counts as angle count N; per-tag credits are (N × per_tag_rate) / angles_per_tag (K). quote_breakdown rows show angle_count and angles_per_tag when scaled.
// Metered orgs: metadata may include estimate_breakdown and min/max billable intervals.
```

### Poll run status
```
GET /v1/simulations/{simulation_uuid}
// status: CREATED | IN_PROGRESS | COMPLETED | FAILED | CANCELLED
// Poll every 15s with backoff until terminal.
```

### List runs
```
GET /v1/simulations?status=COMPLETED&agent_uuid=...&limit=50&offset=0
GET /v1/simulations/scenarios/{scenario_uuid}   // runs for one scenario
```

### Cancel / delete a run
```
POST   /v1/simulations/{simulation_uuid}/cancel
DELETE /v1/simulations/{simulation_uuid}   // terminal runs only
```

### Fetch evaluation results
```
GET /v1/simulations/evaluations/{evaluation_job_uuid}
// evaluation_job_uuid from the run record's evaluation_jobs[].
// Flat GetEvaluationResponse (no success envelope): evaluation_job_uuid, simulation_uuid,
// current_status, evaluation { ... }, created_at, updated_at.
// evaluation keeps the report fields: summaries (executive_summary, improvements_summary,
// improvements), each skill with grade_label / grade_color and rows, steps with transcripts,
// and errors.

GET /v1/simulations/{simulation_uuid}/evaluation
// Gateway reporting route — { success, data }. data.evaluation.skills[].grade_label is the
// rubric label (Optimal, Proficient, Marginal, Substandard, Critical, or Incomplete).
// Each skill also has grade_color. Rows are on skills[].evaluations. A question row has
// verdict (correct, partial, or incorrect), question, and answer. There is no numeric grade.
// Public routes omit angles, dag_walkthrough, objective_satisfaction_trace, each turn's
// reasoning, termination_outcome, and termination_reason.
```

### Structured run output (JSON)
```
GET /v1/simulations/{simulation_uuid}/output
// Allowlisted JSON for a completed run (application/json): id, name, outcome, reason,
// started_at, completed_at, duration_seconds, total_messages, and history.entries[].
// Each entry has index, transcript_index, timestamp, kind, and transcript_entry
// (timestamp, from_agent, to_agent, content, files). files entries have name, key,
// mime_type, and size_bytes. Messages to or from the engine (system) are omitted.
// The response does not include input, usage, objective_progress, run_state, engine
// events, or agent I/O records.
// Use this for programmatic conversation inspection; use /files for binary artifacts.
```

### Download run artifacts (binary)
```
GET /v1/simulations/{simulation_uuid}/files?path=files/<artifact_id>/<sha256>/report.pdf
// `path` is required, relative to the run directory, and MUST start with files/.
// A run's files are stored at files/<artifact_id>/<sha256>/<name>.
// Response is application/octet-stream — write response.content to disk; do not JSON.parse.
// Typed SDK clients may not support binary yet; use raw HTTP (curl, requests, fetch arrayBuffer).
// 400 if path is missing / traverses / lacks the files/ prefix; 403 wrong workspace; 404 missing run or file.
```

### Poll pattern (Python)
```python
import requests, time

BASE = "https://<gateway>/api/v1"
H = {"Authorization": "Bearer <key>"}

resp = requests.post(f"{BASE}/engine/simulate/scenario", headers={**H, "Content-Type": "application/json"},
    json={"scenario_uuid": SCENARIO_UUID, "agent_uuid": AGENT_UUID, "evaluate_on_complete": True})
resp.raise_for_status()
run_uuid = resp.json()["simulation_uuid"]

while True:
    r = requests.get(f"{BASE}/simulations/{run_uuid}", headers=H, timeout=30)
    r.raise_for_status()
    status = r.json().get("status", "").upper()
    if status == "COMPLETED": break
    if status in ("FAILED", "CANCELLED"): raise RuntimeError(f"Run {status}")
    time.sleep(15)
```

## Favorites (baselines)

A Favorite pins one run group as the baseline its agent is measured against. `pinned_at` is the time the Favorite was first saved. It is not updatable, so moving a Favorite to a newer run keeps that time.

### List Favorites
```
GET /v1/gold-standards?agent_uuid=...&limit=100&offset=0
```

### Pin a run group
```
POST /v1/gold-standards
{"run_group_uuid": "...", "label": "Nightly baseline"}
```
The run group must be evaluated. Its agent and scenarios are read from its members. Set `solo: true` to pin a single run rather than the batch it leads.

### Move a Favorite to a newer run
```
PATCH /v1/gold-standards/{gold_uuid}
{"run_group_uuid": "..."}
```

Unpinning and replaying a Favorite are workbench-only.

## Jobs

Most async operations return a `job_uuid`. Use the Jobs API to monitor all of them uniformly.

```
GET    /v1/jobs?current_status=PROCESSING&limit=50&offset=0
GET    /v1/jobs/{job_uuid}
POST   /v1/jobs/{job_uuid}/cancel    // while PENDING or PROCESSING
POST   /v1/jobs/{job_uuid}/retry     // when FAILED (eligibility depends on job_type)
DELETE /v1/jobs/{job_uuid}           // terminal states only
```

Job fields: `uuid`, `job_type`, `current_status`, `current_progress_text`, `progress_percentage`, `error_details`, `task_id`, `created_at`, `updated_at`.

## Usage & Spend

```
GET /v1/billing/balance
// Flat (no envelope): { credits_remaining, credits_used, plan, billing_period_end }
// for the API key's organization. Customer billing credits — not per-run USD telemetry.

GET /v1/usage/events
  ?product_area=scenario_run          // also scenario_generation, evaluation, ...
  &simulation_uuid=...
  &job_uuid=...
  &scenario_uuid=...
  &simulation_job_uuid=...
  &evaluation_job_uuid=...
  &failed=false
  &event_start_from=2026-01-01T00:00:00Z
  &event_start_to=2026-12-31T23:59:59Z
  &limit=100&offset=0

GET /v1/usage/events/{event_id}

GET /v1/usage/calls
  ?event_uuid=...
  &provider_name=anthropic
  &model_name=claude-3-5-haiku-20241022
  &call_start_from=2026-01-01T00:00:00Z
  &call_start_to=2026-12-31T23:59:59Z
  &limit=100&offset=0
```

Usage events are LiteLLM/compute **telemetry** (flat array of event objects). There is no top-level `credits` field — sum platform USD spend with `actual_total_event_cost` (or `actual_total_llm_cost` for LLM-only). Billing debits are written separately to the ledger (`GET /v1/billing/balance` for org balance). Each event aggregates one or more calls. Drill path: filter events by `simulation_uuid` → get `event_uuid` → list calls with `event_uuid` for per-model token detail. `event_start_to` / `call_start_to` are exclusive upper bounds (`<`), not inclusive.

## Audit logs

```
GET /v1/logs?from=2026-01-01T00:00:00Z&to=2026-01-31T23:59:59Z&limit=50&offset=0
// Gateway reporting route — { success, data: [ ...entries ], pagination: { page, offset, limit, total, totalPages } }.
// Optional filters: actor, action. Both from and to required together.
```

## Org tag overlay (operator routes)

```
GET    /api/v1/client-tags?organization_uuid=<org>                        // rows as stored + seal status
GET    /api/v1/client-tags/{skill_tag}?organization_uuid=<org>
PUT    /api/v1/client-tags/{skill_tag}?organization_uuid=<org>            // create or update; qna optional; dry_run in body
POST   /api/v1/client-tags/{skill_tag}/strip-qna?organization_uuid=<org>  // { "dry_run": false }
DELETE /api/v1/client-tags/{skill_tag}?organization_uuid=<org>&dry_run=false
// Called on verifyax-api directly with the service X-API-Key; not exposed through the gateway.
// backend/verifyax-api/scripts/org_tags.py wraps them and is a dry run until --commit.
```

## Auth — One-time Login Token

Mint a single-use browser-session link for a human operator from a backend job:

```
POST /v1/auth/one-time-login-token
// Returns: { "one-time-login-token": "...", "example_links": { "home": "...", "workbench": "..." } }
// Pass the token in the URL fragment (#one-time-login-token=...), not the query string.
// Short-lived, single-use; redeems into a webapp session for the API key's user.
```

## Skill Tags

Discover tags on the public API with your workspace API key:

```
GET https://console.verifyax.com/api/v1/tags
Authorization: Bearer <api-key>
```

Returns a **bare JSON array** — global catalogue merged with your organization's custom overlay. Org-specific tags have `custom: true`; global tags have `custom: false`.

```json
[
  {
    "name": "empathy",
    "category": "social",
    "description": "...",
    "benchmark_family": null,
    "allowed_scenario_types": ["info_exchange", "interview"],
    "custom": false
  }
]
```

**Each tag object:**

| Field | Meaning |
|-------|---------|
| `name` | Canonical id — pass this string in `tags` / `tag_pool` on generate |
| `category` | Grouping label |
| `description` | What capability the tag measures |
| `benchmark_family` | Benchmark family id — a string, an **array** of strings (e.g. `["gaia", "browsecomp"]`), or `null` for normal tags |
| `allowed_scenario_types` | Which `scenario_type` values may use this tag: `info_exchange`, `interview`, both, or `[]` (not selectable) |
| `custom` | `true` when the tag comes from your org overlay |

### Let the API pick the tags

Two endpoints rank tags for you, so you do not have to filter the whole catalogue by hand. Both derive the tenant from the API key and both already restrict results to the `scenario_type` you pass.

```
POST /v1/scenarios/tag-recommendation
{
  "scenario_type": "info_exchange | interview",   // required
  "context_prompt": "string",                     // at least one of context_prompt / agent_uuid
  "agent_uuid": "uuid"                            // an A2A agent may trigger a live agent-card fetch
}
// 200: a BARE ARRAY of tag objects in recommendation order, same shape as GET /api/v1/tags.
// 400 missing context and agent, or bad scenario_type. 404 agent not in workspace.
// 503 / 504 recommender dependency down or too slow -- fall back to the catalogue.
```

```
POST /v1/scenarios/tag-search
{
  "scenario_type": "info_exchange | interview",   // required
  "query": "de-escalate angry customer",          // required, >= 2 chars, natural language
  "limit": 20                                     // 1-100, default 50
}
// 200: { "success": true, "data": { "skill_tags": ["name", ...] } } -- NAMES ONLY, ranked by
// embedding similarity, no LLM. Note the wrapper: this one is not a bare array.
// A per-user rate limit applies on top of the workspace limit.
```

Recommendation is the Workbench's own pipeline (embeddings + LLM, capped at 20); search is pure similarity and cheaper. Both are advisory: the caps and compatibility rules below still apply to whatever you send to generate.

**Tag selection checklist (do this before `POST /v1/scenarios/generate`):**

1. Get candidates — `POST /v1/scenarios/tag-recommendation` or `/tag-search` for a shortlist, or `GET /api/v1/tags` for the whole array.
2. Filter tags where `allowed_scenario_types` includes your chosen `scenario_type`. When the field is omitted, treat as both types allowed.
3. Skip tags with `allowed_scenario_types: []`.
4. Pass each tag's **`name`** (exact string) in `tags` or `tag_pool`, at most 5 for `info_exchange` and 1 for `interview`.

**Compatibility rules, all enforced on the request:**

- Benchmark tags (`benchmark_family` set, except `qna`) → **`info_exchange` only**.
- QnA tags (`benchmark_family: "qna"`) → **`interview` only**, and must be the **sole** tag.
- Unknown tag names → rejected.

`POST /v1/scenarios/generate` validates tag **counts, existence and scenario-type compatibility synchronously**: an over-cap list is **422** and an unknown or incompatible tag is **400**, both before any `scenario_creation` job is queued and before any credit is held. Do not expect a 201 and a FAILED job to poll for — read the 400 and fix the tag list. A job created from an accepted request can still fail for other reasons, so keep polling `GET /v1/jobs/{job_uuid}` and reading `error_details`. Worker messages may mention `--list-tags` — that is a **CLI-only** flag; ignore it and re-check the tag catalogue endpoint instead.

## Step-by-Step: Full Workflow

1. **Register agent** — `POST /v1/agents` → store `agent_uuid`
2. **Verify connectivity** — `POST /v1/agents/tests/agent-card` or `a2a-connection` / `mcp-connection` before committing
3. **Discover tags** — `POST /v1/scenarios/tag-recommendation` (or `/tag-search`) for a ranked shortlist, or `GET /api/v1/tags` → filter by `allowed_scenario_types` for your `scenario_type`
4. **Generate scenario** — `POST /v1/scenarios/generate` (or `generate-from-qna` for fixed Q&A) → store `uuid` + `job_uuid`
5. **Wait for scenario** — poll `GET /v1/jobs/{job_uuid}` until `COMPLETED` (a bad tag list is already a 400 on step 4; a `FAILED` job here is some other cause, so read `error_details`)
6. **Estimate cost** — `POST /v1/engine/workspace-credit-preview` (exact fixed price or metered estimate)
7. **Trigger run** — `POST /v1/engine/simulate/scenario` with `evaluate_on_complete: true` → store `simulation_uuid`
8. **Poll run** — `GET /v1/simulations/{simulation_uuid}` every 15s until `COMPLETED`
9. **Fetch evaluation** — `GET /v1/simulations/{simulation_uuid}/evaluation` (gateway `{ success, data }`) or `GET /v1/simulations/evaluations/{evaluation_job_uuid}` (flat). Read `skills[].grade_label`. Question rows are `skills[].evaluations[].verdict`.
10. **Fetch output** (optional) — `GET /v1/simulations/{simulation_uuid}/output` for the served conversation in `history.entries`
11. **Download artifacts** (optional) — `GET /v1/simulations/{simulation_uuid}/files?path=files/...` (binary; raw HTTP)
12. **Track spend** — `GET /v1/usage/events?simulation_uuid=...`

## Common Errors

| Code | Meaning |
|------|---------|
| 400  | Bad request — check parameters or body |
| 401  | Missing, malformed, or revoked API key |
| 402  | Payment required — insufficient credits for the operation |
| 403  | Key valid but resource belongs to another workspace / insufficient permissions |
| 404  | Resource not found |
| 409  | Conflict — e.g. deleting a scenario that still has runs, or duplicate name |
| 422  | Validation error — request body or parameters failed validation |
| 429  | Rate limited — honor `Retry-After`, else exponential backoff |
| 500  | Internal server error |
| 502  | Upstream/billing failure — gateway couldn't get a valid response |

### Tag errors on generate (rejected on the request, not a failed job)

Every endpoint where you choose the tags — `POST /v1/scenarios/generate` and `POST /v1/scenarios/{scenario_uuid}/generate-copy` — checks them on the request, before a job exists and before any credit is held. `generate-from-qna` picks its own tag, so none of these apply there.

| Code | Message | Likely cause | Fix |
|------|---------|--------------|-----|
| 422 | `tags may have at most N entries for scenario_type=…` | Over the cap (body validation) | 5 for `info_exchange`, 1 for `interview` |
| 400 | `tags are not available for scenario_type=…` | Unknown `name`, or one the type disallows | Re-fetch `GET /api/v1/tags` or call `/tag-search`; use exact `name` values |
| 400 | `does not support … benchmark tags` | Benchmark tag with wrong `scenario_type` | Use `info_exchange`, or pick non-benchmark tags |
| 400 | `QnA tags are only supported for 'interview'` | QnA tag with `info_exchange` | Switch to `interview` or remove the QnA tag |

The split is worth knowing: counts and shape are body validation (**422**), while tag existence and compatibility are checked against the catalogue (**400**).

### Async scenario_creation failures (201 then FAILED job)

A job can still fail after an accepted request — generation itself, not tag selection. Poll `GET /v1/jobs/{job_uuid}` and read `error_details`. Worker messages may mention `--list-tags`; that is a **CLI-only** flag, so ignore it and use the tag catalogue endpoint.
