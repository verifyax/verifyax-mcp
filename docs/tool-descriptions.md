# Tool descriptions

These are the descriptions Claude reads to decide when to call each tool. They follow the rules
in `CLAUDE.md` (action verb first, name the key inputs, say what it returns, flag blocking tools,
never mention HTTP/REST/endpoints) and are the source of truth — keep the strings in the tool
files in sync with this file.

Each entry notes the rationale for non-obvious wording.

## list_compatible_tags

> Lists the full skill-tag catalogue filtered to tags compatible with a given scenario type
> (info_exchange or interview). Use recommend_scenario_tags or search_scenario_tags for a ranked
> shortlist when the user gave natural language or the list is too large. Returns each tag’s name,
> category, description, requires_authored_file (for generate_scenario tag_files), and flags QnA
> tags that must be the only tag.

**Rationale.** Positions this tool as the exhaustive filter, not the only discovery path. Calling out QnA's sole-tag rule pre-empts a common generation mistake.

## recommend_scenario_tags

> Suggests skill tags for a scenario type using the Workbench pipeline (embeddings plus LLM, up to
> about 20 tags). Use when the user describes a scenario or agent and wants a ranked shortlist
> before generate_scenario. Prefer this over list_compatible_tags when the catalogue is large or the
> user gave natural-language context. Read-only. Provide context_prompt and/or agent_uuid (at least
> one). On recommender timeout or unavailability, try search_scenario_tags or list_compatible_tags.

**Rationale.** Aligns MCP with REST tag-recommendation and steers models away from loading the full catalogue when context is available.

## search_scenario_tags

> Finds skill tags for a scenario type by embedding similarity to a natural-language query (no LLM).
> Cheaper than recommend_scenario_tags — good for “find tags about X”. Read-only. A per-user
> tag-search rate limit applies in addition to the workspace public API limit; on rate limit, honor
> Retry-After, wait and retry, or use list_compatible_tags.

**Rationale.** Names the extra gateway rate limit so hosts do not hammer search when recommendation is slow.

## register_agent

> Registers an AI agent in VerifyAX given its name, connector type (A2A, API, DIRECTLINE for
> Copilot Studio, or MCP), URL, and optional auth or connector settings. For A2A agents it first
> verifies the agent card is reachable; DIRECTLINE and MCP agents are probed before creation.
> Returns the new agent’s uuid and whether connectivity was checked.

**Rationale.** Naming the inputs (name, URL, type, auth/connectors) helps Claude map a sparse user
request. Stating the pre-create connectivity check sets the expectation that a failure means
"nothing was created", so Claude won't assume a partial state.

## list_agents

> Lists the AI agents registered in your VerifyAX workspace, optionally filtered by connector type
> (A2A, API, DIRECTLINE, EXTENSION, or MCP). Returns each agent’s uuid, name, type, and URL.

## delete_agent

> Permanently deletes an agent from your VerifyAX workspace by its uuid. This cannot be undone.
> Returns confirmation of the deletion.

**Rationale.** "Permanently … cannot be undone" is deliberate — it nudges Claude to confirm intent
with the user before calling. Also carries the `destructiveHint` annotation.

## generate_scenario

> Generates a new test scenario of a given type (info_exchange or interview) with optional skill
> tags, optional tag_files topics for file-tested tags, and context. Invalid tag names or incompatible tags fail immediately with 400/422 before a
> job is queued; use recommend_scenario_tags, search_scenario_tags, or list_compatible_tags to pick
> valid tag names. Typically takes 30s–2min; task-capable MCP clients receive a pollable task
> handle immediately, while others block until generation finishes. Set num_scenarios greater than 1
> for batch mode (requires tag_pool). Returns the new scenario’s uuid, or batch uuids when batching,
> or a structured error if generation fails for other reasons after the job starts.

**Rationale.** The duration note sets latency expectations for blocking hosts; the task note tells
task-capable clients not to re-call. Synchronous tag validation avoids polling for bad tag lists.

## list_scenarios

> Lists the test scenarios in your VerifyAX workspace, optionally filtered by type (info_exchange
> or interview) and status. Returns each scenario’s uuid, name, type, and status.

## get_scenario

> Fetches one test scenario by uuid with enough detail to reuse it for preview_run_cost or
> evaluate_agent. Read-only. Returns uuid, name, type, status, description, tags when present,
> and context_prompt when the record includes it. If tags are missing from the response, reuse tags
> from generation time or ask the user.

**Rationale.** `list_scenarios` is summary-only; the chat agent needs one record before costing or
evaluating “the Support suite”. The tags note avoids silent empty tag lists when GET omits them.

## delete_scenario

> Permanently deletes a scenario from your VerifyAX workspace by its uuid. This cannot be undone
> and fails if simulation runs still reference the scenario. Returns confirmation of the deletion.

**Rationale.** The "fails if runs still reference it" clause explains the likely conflict error in
advance, so Claude can suggest deleting the runs first.

## evaluate_agent

> Runs an agent against a scenario and evaluates the result end to end. Typically takes 30s–30min;
> task-capable MCP clients receive a pollable task handle immediately, while others block until the
> evaluation completes. Give it an agent uuid and a scenario uuid; it previews cost, runs the
> simulation, waits for it, and returns the evaluation report with skill grade_labels, summaries,
> and recommendations. Optional timeout_minutes (1–240) overrides the scenario default for this run.

**Rationale.** This is the marquee tool. "end to end" + the explicit step list ("previews cost,
runs … waits … returns the evaluation report") tells Claude one call does the whole pipeline — so
it won't try to orchestrate simulate/evaluate separately. The duration and task notes manage
latency expectations for both blocking and polling clients.

## list_recent_runs

> Lists recent simulation runs in your VerifyAX workspace, optionally filtered by status, agent,
> scenario, date range, search text, or run group. Returns each run’s uuid, status, agent,
> scenario, and evaluation handle.

## get_run_details

> Fetches the full details of a single simulation run by its uuid, including its status and the
> evaluation results when they are available. Use after a run to inspect skill grade_labels and
> outcome.

**Rationale.** "when they are available" sets the expectation that evaluation may be absent for an
in-progress run, so a null evaluation isn't read as an error.

## get_evaluation_report

> Fetches the evaluation report for a completed simulation run by its simulation uuid. Read-only.
> Returns each skill’s grade_label, summaries, and recommendations as the platform provides them.
> Does not include the dialogue transcript — use get_run_output for that. If the report is not
> ready yet, returns a structured error; wait and retry or check run status with get_run_details.

**Rationale.** Stable report shape for dashboards: skill grade_labels, summaries, and
recommendations. Distinct from get_run_details (job-based getEvaluation) and from transcript fetch.

## get_run_output

> Fetches the served conversation for a simulation run by its uuid. Read-only. Returns the run’s
> outcome, timing, and history.entries turns, excerpted to a default cap of 12000 characters so a
> full run does not overflow context; optional max_chars overrides the cap (up to 32000). Reports
> truncated, turns_included, and turns_omitted when turns are left out. Use get_evaluation_report
> for skill grade_labels without the conversation.

**Rationale.** Label explanations need the served conversation; keeps tool selection unambiguous
vs report-only tools. The cap and omitted-turn counts keep a long run from overflowing context.

## get_usage_summary

> Summarizes VerifyAX usage events over an optional time range or for a specific simulation,
> scenario, or job. Returns the total event count, a breakdown by product area, and total platform
> spend in USD when reported.

## preview_run_cost

> Estimates the credit cost of running an agent against a scenario before triggering it. Returns the
> estimated credits, your current balance, and any pending committed spend. Optional timeout_minutes
> (1–240) affects the run-cost estimate.

**Rationale.** "before triggering it" positions this as the cheap pre-check ahead of
`evaluate_agent`, so Claude can answer "how much will this cost?" without starting a run.
