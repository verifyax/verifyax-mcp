# v2 backlog

Out-of-scope-for-v1 ideas, parked here per the CLAUDE.md rule ("If a user asks for any of these, write
it down in `docs/v2-backlog.md` and move on"). Nothing here is a bug; these are deferred capabilities.

## New spec capabilities (90-op spec, not yet surfaced)

Surfaced during the 2026-12-11 SDK-vs-spec reconciliation audit (PR #130). The generated
`SimulationScenarioCreateRequest` / `TestCurlAgentRequest` schemas declare fields the SDK and MCP
tools do not yet expose. Each is additive — adding them is a feature, not drift correction.

- **`generate_scenario` → `tag_files`** (`{ [tagName: string]: string }`). An optional short topic per
  file-tested tag (tags whose catalogue entry has `requires_authored_file: true`); the platform writes
  and names the file the NPC sends. Would let callers steer the authored-file topic. Needs: SDK
  `GenerateScenarioRequest.tag_files`, pass-through in `tools/generate-scenario.ts`, and a tool-input
  schema addition. Lowest-friction of the three and the most user-visible.
- **`generate_scenario` → `objective_steps`** (array of `{ description, personality?, context,
  max_rounds_per_objective?, tags? }`). Advanced, `interview`-only, `num_scenarios=1`, explicit-tags-only;
  author-supplied NPC objective steps used verbatim instead of the generated objective queue. **Gated by
  a server-side feature flag** (rejected when disabled), so wiring it up is only useful once the flag is
  generally available. Defer until then.
- **`testApiAgentCurl` → tighten `session`.** The hand-typed `session?: Record<string, unknown>` could be
  narrowed to the spec's `{ command?: string; response_session_id_jsonpath?: string }`. Pure type
  precision (no runtime change); roll into whichever PR next touches `agents.ts`.

## Previously parked (from earlier sessions)

- Remote MCP hosting beyond the shipped Streamable HTTP transport; OAuth (bring-your-own-key is v1).
- smithery.ai listing.
