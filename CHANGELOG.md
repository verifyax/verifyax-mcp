# Changelog

All notable changes to `@verifyax/sdk` and `@verifyax/mcp-server` are documented here. The two
packages are versioned in lockstep for v1.x. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.2] - 2026-12-29

**0.5.2** ships allowlisted public evaluation and run output in the MCP tools and SDK, refreshes the
OpenAPI mirror (90 operations), and drops score/trigger helpers the gateway no longer exposes.

Resynced the SDK's OpenAPI mirror to the canonical gateway spec (now 90 operations). The spec
dropped the score-shortcut endpoints that upstream issue #3095 flagged as wrongly enveloped, so the
SDK helpers built on them are removed. A follow-up pass then reconciled four SDK-vs-spec drifts
exposed by the sync, each verified against the live API first.

Public evaluation and run-output routes now return the allowlisted report and conversation
(verification#7842). Tool copy talks about skill labels. The published OpenAPI description for
`GET /output` still references stored `SimulationOutput`; hand-written SDK/MCP types match the
served contract.

### Breaking

- **Public evaluation and run output are allowlisted.** `GET /simulations/{id}/evaluation`,
  `GET /simulations/evaluations/{job}`, and `GET /simulations/{id}/output` now return only the
  report and conversation the platform serves to a workspace API key. Evaluation keeps skill
  `grade_label` / `grade_color`, rows, steps with transcripts, summaries, and errors, and omits
  `angles`, `dag_walkthrough`, `objective_satisfaction_trace`, turn `reasoning`,
  `termination_outcome`, and `termination_reason`. Run output is `id`, `name`, `outcome`, `reason`,
  timing, `total_messages`, and `history.entries[]` (`index`, `transcript_index`, `timestamp`,
  `kind`, `transcript_entry`); it no longer includes `input`, `usage`, engine events, agent I/O, or
  `system` messages. `get_run_output` now excerpts `history.entries` by turn (legacy
  `messages` / `rounds[].messages` still work during rollout). Tool copy for `evaluate_agent`,
  `get_run_details`, `get_evaluation_report`, and `get_run_output` talks about skill labels and the
  served conversation.
- **Removed `simulations.getEvaluationScores()` and `simulations.getScores()`** from `@verifyax/sdk`,
  along with the `EvaluationScores`, `SimulationScoreEnvelope`, and `BatchSimulationScoresEnvelope`
  types. Their endpoints (`GET /simulations/{id}/evaluation/scores` and batch `GET /simulations/scores`)
  were removed from the canonical spec — they declared a `{ success, data }` envelope the live API
  never returned (upstream #3095). Scores remain available via `getEvaluationReport()` /
  `getEvaluation()` on the evaluation payload. No MCP tool used the removed helpers.
- **Removed `simulations.triggerEvaluation()`** and the `TriggerEvaluationResponse` type from
  `@verifyax/sdk`. `POST /engine/evaluate/trigger` no longer exists in the live API (confirmed
  2026-12-11). Evaluation is queued automatically via `evaluate_on_complete` on the run, so the run
  carries `evaluation_job_uuid`; the dead trigger fallback in `evaluate_agent` is gone (the existing
  guard still returns actionable guidance if a run ever completes without an evaluation job).
- **Reshaped `agents.testApiAgentCurl()`'s request body** to the spec's nested shape —
  `{ curl: { message: { command, response_message_jsonpaths? }, session? }, timeout? }` — replacing
  the flat `{ curl_command }`. The previous flat body did not match the gateway's `TestCurlAgentRequest`.
- **`register_agent`: renamed the `include_full_context` parameter to `include_full_scenario` and
  removed `max_requests_per_minute`** (SDK `AgentParameters` likewise; `IncludeFullContext` →
  `IncludeFullScenario`). The gateway's agent-parameters are `include_full_scenario` /
  `include_message_history`; `max_requests_per_minute` is no longer an accepted knob.

### Changed

- Synced `packages/sdk/openapi/verifyax.yaml` to the live canonical spec (73 → 90 operations) and
  regenerated `types.gen.ts` + provenance. Refreshed the `docs/verifyax-api.md` reference mirror to
  the canonical SKILL.md (adds the Favorites/baselines section; drops the manual-trigger section).
- `generate_scenario` no longer sends the `definition_format` field. Generation now defaults to the
  new engine's `simulation_input` format (verifyax/verification#5501, closed 2026-10-15), and the
  gateway strips undocumented generate fields anyway.

### Added

- **`generate_scenario` → `tag_files`:** optional per-tag topics for file-tested skill tags
  (`GenerateScenarioRequest.tag_files` in `@verifyax/sdk`, pass-through on the MCP tool).
- **`list_compatible_tags`:** returns `requires_authored_file` so callers know which tags accept
  `tag_files` on generate.

### Fixed

- **`register_agent`:** accepts deprecated `include_full_context` as an alias for
  `include_full_scenario` (errors when both disagree).
- **`@verifyax/sdk` README:** simulations resource table no longer lists removed score/trigger helpers.

## [0.5.1] - 2026-12-14

Patch release: every MCP tool call is recorded at info level for usage tracing without logging API
keys.

### Changed

- **`@verifyax/mcp-server`:** Logs every tool call at info (`tool`, `key_fingerprint`, `success`,
  `duration_ms`). The API key is never written; failures keep their existing error log lines.
  Long-running task tools (`generate_scenario`, `evaluate_agent`) audit on completion or client
  cancel; thrown status polls during task refresh are logged before the poll rethrows.

## [0.5.0] - 2026-11-16

Node 22 is now the minimum runtime, and every dependency-security override is a targeted,
self-healing floor maintained automatically by a new bump workflow. This release also rolls up a
run of transitive advisory fixes across the hono stack, `qs`, `body-parser`, `fast-uri`, and
`ip-address`.

### Breaking

- **Dropped Node 20 support; `engines.node` is now `>=22`.** Node 20 reached end-of-life on
  2026-04-30, and the toolchain moved past it (`msw` 3.x and the MCP Inspector family require
  Node `>=22.12`, which was breaking dev bumps on the Node 20 CI leg). CI now tests Node 22 and 24
  — the LTS line the runtime images already ship on.

### Added

- `Override floor bumps` workflow (`scripts/bump-override-floors.mjs`, `pnpm fix:override-floors`)
  that auto-raises stale _targeted_ pnpm override floors to their patched version and opens a PR.
  Turns the recurring manual floor bump into a review-and-merge; packages without a targeted floor
  are reported for manual handling, not changed.

### Security

- Raised the targeted `hono` pnpm override floor from `4.13.7` to `4.13.11`
  ([GHSA-5r4p-p66f-jhc7](https://github.com/advisories/GHSA-5r4p-p66f-jhc7): `serveStatic` decodes
  the request path a second time, bypassing middleware on static paths). `hono` is a transitive
  production dependency via `@modelcontextprotocol/sdk`; the lockfile now resolves it to `4.13.11`.
- Added a targeted `body-parser` override floor (`>=2.0.0 <2.4.0` → `2.4.0`) for
  [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828) (DoS); it reaches the
  production tree via `express`.
- Raised the targeted `fast-uri` override floor from `3.1.8` to `3.1.9`
  ([GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg) URI scheme spoofing,
  [GHSA-wjr9-j795-jxcr](https://github.com/advisories/GHSA-wjr9-j795-jxcr) host confusion).
- Raised the targeted `ip-address` override floor from `10.7.1` to `10.7.4`
  ([GHSA-rxp7-6hxx-x8q5](https://github.com/advisories/GHSA-rxp7-6hxx-x8q5)). Both reach the
  production tree transitively via `@modelcontextprotocol/sdk`.
- Converted the `qs` blanket override pin (`6.16.0`) to a targeted, self-healing floor
  (`<6.16.1` → `6.16.1`) for [GHSA-6pq8-jhm2-2vcw](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw)
  (`qs.stringify` DoS); it reaches the production tree via `express`. Now covered automatically by
  the override-floor-bump workflow.
- Converted the `@hono/node-server` blanket override pin (`1.19.15`) to a targeted, self-healing
  floor (`<2.1.3` → `2.1.3`) for
  [GHSA-rmxm-3fg6-px4f](https://github.com/advisories/GHSA-rmxm-3fg6-px4f) (`serveStatic` path
  decoding). It is now a production transitive via `@modelcontextprotocol/sdk` (which accepts
  `^1.19.9 || ^2.0.5`); the advisory is patched only in 2.x. This was the last blanket pin — all
  security overrides are now targeted and auto-covered.
- Raised the `@hono/node-server` (`<2.1.6` → `2.1.6`) and `hono` (`<4.13.16` → `4.13.16`) override
  floors for [GHSA-qv5m-9pm6-hqp3](https://github.com/advisories/GHSA-qv5m-9pm6-hqp3),
  [GHSA-jpvv-r467-5p4w](https://github.com/advisories/GHSA-jpvv-r467-5p4w), and the `hono` `mount()`
  path-forwarding advisory.

### Fixed

- `Override floor bumps` workflow: the PR push used `--force-with-lease`, which rejects with
  "stale info" once the bot branch exists (a fresh checkout never fetched it). Use `--force` — the
  branch is bot-exclusive and force-updated each run. (This had the bot correctly raise the floors
  but fail to open the PR.)

## [0.4.1] - 2026-10-08

Patch release: MCP scenario generation targets the new engine by default, and the SDK spec syncs
new gateway endpoints and types.

### Changed

- `@verifyax/mcp-server`: `generate_scenario` sends `definition_format: simulation_input`, so MCP
  scenario generation writes a new-engine document until the API default changes
  (verifyax/verification#5501).
- `@verifyax/sdk`: optional `definition_format` on `GenerateScenarioRequest`. The field is absent
  from the published OpenAPI schema; the gateway still forwards it.

### Added

- `@verifyax/sdk`: synced published OpenAPI spec — NFR gate policy, connection readiness and
  preflight, NFR run decision, and related request/response types.

## [0.4.0] - 2026-10-05

Read tools for the VerifyAX chat agent — fetch one scenario, evaluation reports, and run dialogue
output without replacing blocking evaluate/generate flows.

### Added

- `@verifyax/mcp-server`: `get_scenario` (`readOnlyHint`) — compact scenario record for reusing a
  suite before `preview_run_cost` or `evaluate_agent`.
- `@verifyax/mcp-server`: `get_evaluation_report` (`readOnlyHint`) — stable evaluation report via
  the simulation reporting shortcut; structured not-ready errors with retry guidance.
- `@verifyax/mcp-server`: `get_run_output` (`readOnlyHint`) — structured run output with default
  12000-character cap and explicit truncation metadata.

## [0.3.7] - 2026-09-29

Patch release: malformed HTTP bodies return JSON-RPC instead of an HTML error page, and
dependency overrides no longer freeze packages below a patched version.

### Fixed

- `@verifyax/mcp-server`: the Streamable HTTP transport answers body-parser failures with JSON-RPC
  (`-32700` Parse error for malformed JSON, `-32600` Invalid Request for other 4xx body errors)
  instead of Express's HTML error page, and logs one warning without a stack trace.

### Security

- Replaced blanket `fast-uri` and `ip-address` pnpm overrides that pinned those packages below
  their patched versions. The lockfile now resolves `fast-uri` 3.1.7 and `ip-address` 10.5.1.

### Changed

- CI fails when a blanket pnpm override pins a version covered by a GitHub advisory, and runs on a
  daily schedule so a new advisory surfaces without waiting for a push.
- README explains why the manual `claude mcp add` command tracks the current server (unpinned) and
  why it must name the `verifyax-mcp-server` binary.

## [0.3.6] - 2026-09-28

MCP catalogue v1.1 — Workbench-style tag discovery tools and SDK methods, plus docs aligned with
synchronous tag validation on scenario generate.

### Added

- `@verifyax/sdk`: `ScenariosResource.recommendTags()` and `searchTags()` for gateway tag discovery.
- `@verifyax/mcp-server`: `recommend_scenario_tags` and `search_scenario_tags` (read-only catalogue v1.1).

### Changed

- OpenAPI mirror synced from `https://console.verifyax.com/openapi.yaml` (tag-recommendation, tag-search, synchronous generate tag validation).
- `@verifyax/mcp-server`: tool descriptions and `docs/verifyax-api.md` aligned with synchronous tag validation on `POST /v1/scenarios/generate` (400/422 before enqueue; interview tag cap 1).

## [0.3.5] - 2026-09-10

MCP Tasks for long-running tools — clients that declare task support get a pollable handle instead
of holding `tools/call` open for the full generation or evaluation.

### Added

- `@verifyax/mcp-server`: MCP Tasks (experimental SEP-1686 / SDK 1.30) for `generate_scenario` and
  `evaluate_agent`. Task-capable clients receive a `CreateTaskResult` immediately and poll
  `tasks/get` / `tasks/result`; others keep the existing blocking behaviour via
  `execution.taskSupport: 'optional'`.
- `@verifyax/mcp-server`: cooperative `tasks/cancel` maps to VerifyAX job/simulation cancel APIs.
  Task state is held in memory for the server process or HTTP session lifetime.

### Changed

- `@verifyax/mcp-server`: tool descriptions for `generate_scenario` and `evaluate_agent` note both
  task and blocking modes and the typical duration range (evaluate up to ~30 min).

## [0.3.4] - 2026-09-07

Security hotfix and release-pipeline hardening following the second engineering review.

### Security

- Replaced synchronous PBKDF2 API-key fingerprints in the HTTP transport with keyed HMAC-SHA-256
  fingerprints and added a direct-peer session-initialization limiter.
- Updated the MCP SDK and pinned patched transitive versions; the production dependency audit now
  reports no known vulnerabilities.

### Changed

- CI now audits production dependencies, pins third-party actions to immutable commits, and fails
  main/tag integration runs when the live key or agent fixture is missing.
- Publishing now requires an immutable tag with successful CI, reruns the complete deterministic
  gate, publishes npm, and only then creates the GitHub Release that triggers registry publishing.
- The flagship integration test fails when its compatible tag or evaluation job is unavailable
  instead of returning early.

## [0.3.3] - 2026-07-28

Patch release: fix credit previews failing when `num_runs` is omitted.

### Fixed

- `@verifyax/mcp-server`: `preview_run_cost` failed with "Request validation failed" whenever
  `num_runs` was omitted — the tool schema documents `num_runs` as optional with a default of 1,
  but the handler never applied that default and the gateway requires `num_runs` for
  `mode: scenario_run` credit previews. The handler now sends `num_runs: 1` when the caller omits
  it.
- `@verifyax/mcp-server`: the same omission in `evaluate_agent`'s advisory cost preview made
  `credits_estimate` silently come back `null` on every default-run evaluation (the preview error
  is swallowed by design). The preview now also defaults `num_runs` to 1; the `simulate` call is
  unchanged (the engine applies its own server-side default there).

## [0.3.2] - 2026-07-28

Patch release: dev/test environment guards, MCP Inspector convenience scripts, and stricter
base URL handling in the SDK.

### Added

- `@verifyax/mcp-server`: `inspect`, `inspect:dev`, and `inspect:test` convenience scripts for MCP
  Inspector (stdio); they load `.env.*` and forward `VERIFYAX_*` variables to Inspector via `-e`.
- `@verifyax/mcp-server`: `run-with-env-file.mjs` preflight for dev/test — refuses to start when
  `.env.dev` / `.env.test` is missing or still points at production.

### Changed

- `@verifyax/mcp-server`: `start` / `start:dev` / `start:test` use `run-with-env-file.mjs` (sets
  `VERIFYAX_MCP_TARGET_ENV`); the server aborts at startup when a dev/test profile lacks
  non-production `VERIFYAX_*_BASE_URL` values.

### Fixed

- `@verifyax/sdk`: `VerifyaxClient` treats empty or whitespace-only `VERIFYAX_*_BASE_URL` values as
  unset and falls back to production defaults.
- `@verifyax/mcp-server`: `run-with-env-file.mjs` passes `-o` to `dotenv-cli` so `.env.*`
  values override shell `VERIFYAX_*` vars — preflight and runtime now agree.
- `@verifyax/mcp-server`: preflight parses `.env.*` with `dotenv` + `dotenv-expand` (same as
  `dotenv-cli`) so inline `#` comments and `$VAR` expansion cannot bypass dev/test guards.
- `@verifyax/mcp-server`: dev/test guards normalize trailing slashes on base URLs before
  comparing to production, matching SDK client behavior.

## [0.3.1] - 2026-07-15

### Changed

- `@verifyax/sdk`: aligned hand-written types with the OpenAPI spec — `DirectLineParameters`
  region enum and `base_url`, optional `agent_url` on `RegisterAgentRequest`, expanded
  `McpConnectionTestRequest`, `CreditPreviewRequest.num_scenarios`, richer `CreditPreview`
  response fields, and `ListRunsParams` date/search/run-group filters.
- `@verifyax/mcp-server`: `register_agent` now supports DIRECTLINE (Copilot Studio) and MCP
  connector types with pre-registration probes, plus full `agent_parameters` knobs.
- `@verifyax/mcp-server`: `list_agents` filter accepts all five connector types.
- `@verifyax/mcp-server`: `generate_scenario` exposes batch fields (`num_scenarios`, `tag_pool`,
  etc.) and returns batch uuids when batching.
- `@verifyax/mcp-server`: `evaluate_agent` and `preview_run_cost` accept optional
  `timeout_minutes`.
- `@verifyax/mcp-server`: `list_recent_runs` accepts `date_from`, `date_to`, `search`, and
  `run_group_uuid` filters.
- `@verifyax/mcp-server`: `get_usage_summary` accepts `job_uuid`, `simulation_job_uuid`, and
  `evaluation_job_uuid` filters.

### Removed

- `@verifyax/sdk`: `description` on `GenerateScenarioRequest` (not in the spec; the gateway
  strips it on `POST /scenarios/generate`).
- `@verifyax/mcp-server`: `description` input on `generate_scenario` (same reason).

### Fixed

- `@verifyax/mcp-server`: DIRECTLINE registration skips the flat probe when `base_url` or a
  custom `agent_url` would target a different host than the region-based probe; infers
  `DIRECTLINE`/`MCP` from nested connector input when `agent_type` is omitted.
- `@verifyax/mcp-server`: `evaluate_agent` poll budget scales with `timeout_minutes` so long runs
  are not cut off by a fixed 10-minute client timeout.
- `@verifyax/mcp-server`: `generate_scenario` poll budget scales with `num_scenarios` for batch jobs.
- `@verifyax/sdk`: `SimulationsResource.list` now correctly handles the paginated envelope returned by the live API (fixing a regression where it expected a bare array and failed with `runs.map is not a function`).
- `@verifyax/mcp-server`: `list_recent_runs` tool is now resilient to non-array responses from the SDK.
- `@verifyax/sdk`: `getEvaluationReport`, `getEvaluationScores`, and `getScores` now throw when the gateway envelope reports `success: false` or omits the expected payload, instead of returning `undefined` or throwing on missing nested fields.

## [0.3.0] - 2026-07-14

Minor release: regenerate SDK types from the fixed OpenAPI spec and drop the
hand-added spec overrides (issue #25). Includes a breaking change to the
`get_usage_summary` tool output.

### Changed

- `@verifyax/sdk`: regenerated `types.gen.ts` from the updated OpenAPI mirror.
  `UsageEvent` now aliases the spec's `UsageEventResponse` directly (the
  `credits`/`event_uuid` manual intersection is gone); per-event spend is read
  from `actual_total_event_cost`.
- `@verifyax/sdk`: `EvaluationScores` and the score/evaluation-report SDK
  methods now unwrap the gateway's `{ success, data }` envelope instead of
  relying on the live API returning the inner shape directly.
- `@verifyax/sdk`: `BillingBalance` now aliases `PublicBillingBalanceResponse`
  instead of a hand-written interface.

### Removed

- `@verifyax/sdk`: the `credits?` and `event_uuid?` overrides on `UsageEvent`.
- `@verifyax/sdk`: the "spec wraps this in an envelope" override note on
  `EvaluationScores`.

### Breaking

- `@verifyax/mcp-server`: `get_usage_summary` output field `total_credits` is
  renamed to `total_spend_usd` (now sourced from `actual_total_event_cost`,
  representing USD platform spend, not billing credits).

## [0.2.1] - 2026-06-28

Patch release: list `@verifyax/mcp-server` in the official MCP registry. No runtime changes.

### Added

- `@verifyax/mcp-server`: `server.json` (repo root) declaring the server for the MCP registry
  under the `io.github.verifyax` namespace, and an `mcpName` field in `package.json` so the
  registry can verify npm-package ownership.

## [0.2.0] - 2026-06-26

Minor release: remote HTTP transport + a broad API sync with the updated skill. Includes a
**breaking** change to the tag catalogue (see below).

### Added

- `@verifyax/mcp-server`: Streamable HTTP transport (`verifyax-mcp-server-http` bin) with
  per-request API-key auth (`Authorization: Bearer` / `X-VerifyAX-API-Key`), plus a GCP Cloud
  Run deployment under `deploy/gcp/`.
- `@verifyax/sdk`: `agents.testApiAgentDirectline` (Copilot Studio Direct Line connectivity
  probe) and Direct Line agent parameters.
- `@verifyax/sdk`: MCP agent type + `agent_parameters.mcp`; new connectivity probes
  `agents.testA2aConnection`, `agents.testA2aMessage`, `agents.testMcpConnection`;
  `scenarios.generateFromQna`; `simulations.listForScenario`, `getEvaluationReport`,
  `getEvaluationScores`, `getScores` (batch), `getOutput`; `usage.getBalance` (`/billing/balance`).
- `@verifyax/sdk`: `simulate` accepts `scenario_uuids` (batch) and `timeout_minutes`;
  `credit-preview` accepts `timeout_minutes`; `generate` accepts `description`.
- `@verifyax/sdk`: binary downloads via a `responseType: 'arrayBuffer'` request option, exposed as
  `simulations.downloadFile(uuid, path)` (run artifacts → `Uint8Array`); `client.logs.list` audit
  log access; `tags.registerQna` (org QnA benchmark tag registration).

### Changed

- **Breaking (SDK):** the tag catalogue is now fetched from the authed `/api/v1/tags` and returned
  as a **bare JSON array** (was the no-auth `/web/api/v1` `{ success, data }` envelope). `Tag`
  gains `custom` (replacing `client_specific`), and `benchmark_family` may be a string **array**.
- `agent_type` now includes `DIRECTLINE`, `EXTENSION`, `MCP`; `credit-preview` accepts
  `scenario_generation`; error-body parsing now reads `detail` (gateway proxy / underlying-API
  errors) in addition to `message`/`error`.
- `list_compatible_tags` handles array-valued `benchmark_family` when filtering.
- `generate_scenario` tool: dropped `timeout_minutes` (no longer a generate field — it moved to
  the simulate/run step) and added optional `description`.

## [0.1.1] - 2026-06-25

### Fixed

- `@verifyax/mcp-server`: the bin failed to start when launched via a symlink or junction (some
  pnpm-global / npx-cache layouts) — the main-module check compared `import.meta.url` (a realpath)
  against the raw `process.argv[1]`. It now resolves `realpath(argv[1])` first, so symlinked
  launches start correctly. Added a conformance regression test that launches through a junction.

## [0.1.0] - 2026-06-25

First public release. `@verifyax/sdk` and `@verifyax/mcp-server` published to npm.

### Added

- `@verifyax/sdk`: typed REST client with resource accessors (agents, scenarios, simulations,
  jobs, tags, usage), a typed error hierarchy, and in-SDK polling helpers.
- `@verifyax/sdk`: automatic retry of 429 and transient gateway errors (502/503/504) with
  exponential backoff honoring `Retry-After` (`maxRetries`, `retryBaseMs` options).
- `@verifyax/mcp-server`: MCP server over stdio exposing all 12 v1 tools, with structured tool
  errors and stderr JSON logging.
- Async scenario-failure messages are mapped to actionable `suggested_fix` hints.
- Documentation: top-level README, per-package READMEs, `docs/tool-descriptions.md`,
  `CONTRIBUTING.md`.

[Unreleased]: https://github.com/verifyax/verifyax-mcp/compare/v0.5.2...HEAD
[0.5.2]: https://github.com/verifyax/verifyax-mcp/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/verifyax/verifyax-mcp/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/verifyax/verifyax-mcp/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/verifyax/verifyax-mcp/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/verifyax/verifyax-mcp/compare/v0.3.7...v0.4.0
[0.3.7]: https://github.com/verifyax/verifyax-mcp/compare/v0.3.6...v0.3.7
[0.3.6]: https://github.com/verifyax/verifyax-mcp/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/verifyax/verifyax-mcp/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/verifyax/verifyax-mcp/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/verifyax/verifyax-mcp/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/verifyax/verifyax-mcp/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/verifyax/verifyax-mcp/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/verifyax/verifyax-mcp/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/verifyax/verifyax-mcp/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/verifyax/verifyax-mcp/releases/tag/v0.2.0
[0.1.1]: https://github.com/verifyax/verifyax-mcp/releases/tag/v0.1.1
[0.1.0]: https://github.com/verifyax/verifyax-mcp/releases/tag/v0.1.0
