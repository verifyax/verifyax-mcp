# @verifyax/mcp-server

An [MCP](https://modelcontextprotocol.io) server that exposes the
[VerifyAX](https://verifyax.com) agent-evaluation platform as conversational tools, so you can
register agents, generate scenarios, run simulations, and read evaluations by just describing
what you want.

Built on [`@verifyax/sdk`](../sdk). For developers who want to script the API directly, use the
SDK or the [`verifyax-api` skill](https://github.com/verifyax/verifyax-plugins-claude) instead.

## Requirements

- Node ≥ 20
- A VerifyAX API key (Settings → API Keys in the [console](https://console.verifyax.com))

## Install

```bash
npm install -g @verifyax/mcp-server
```

The package exposes two binaries:

- `verifyax-mcp-server` — MCP over **stdio** (local MCP clients; API key via env)
- `verifyax-mcp-server-http` — MCP over **Streamable HTTP** (remote deploy; API key from client headers)

With two binaries, `npx` cannot infer a default — use
`npx -y -p @verifyax/mcp-server verifyax-mcp-server` (stdio) or
`npx -y -p @verifyax/mcp-server verifyax-mcp-server-http` (HTTP).

## Configure your MCP client

### Claude Code (stdio — local)

```bash
claude mcp add verifyax --env VERIFYAX_API_KEY=sk-ver-api-... -- npx -y -p @verifyax/mcp-server verifyax-mcp-server
```

### Claude Desktop (stdio — local)

Add to `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "verifyax": {
      "command": "npx",
      "args": ["-y", "-p", "@verifyax/mcp-server", "verifyax-mcp-server"],
      "env": { "VERIFYAX_API_KEY": "sk-ver-api-..." }
    }
  }
}
```

#### Development testing

To point the published package at a non-production VerifyAX gateway, add
`VERIFYAX_BASE_URL` and `VERIFYAX_WEB_BASE_URL` to the MCP client's `env` block (alongside your
API key):

```json
{
  "mcpServers": {
    "verifyax": {
      "command": "npx",
      "args": ["-y", "-p", "@verifyax/mcp-server", "verifyax-mcp-server"],
      "env": {
        "VERIFYAX_API_KEY": "sk-ver-api-...",
        "VERIFYAX_BASE_URL": "https://dev-gateway.example.com/api/v1",
        "VERIFYAX_WEB_BASE_URL": "https://dev-gateway.example.com/web/api/v1"
      }
    }
  }
}
```

Monorepo developers can instead use gitignored `.env.dev` / `.env.test` files and the convenience
scripts below — see [Environments](#environments).

### Remote agent (Streamable HTTP — Cloud Run or local HTTP server)

**Option A — native URL (Cursor v0.48+):**

```json
{
  "mcpServers": {
    "verifyax": {
      "url": "https://your-service.run.app/mcp",
      "headers": {
        "Authorization": "Bearer sk-ver-api-..."
      }
    }
  }
}
```

Do **not** add a `transport` field — Cursor detects Streamable HTTP from the URL.

**Option B — `mcp-remote` bridge (works on all Cursor versions; same pattern as Tavily):**

```json
{
  "mcpServers": {
    "verifyax": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://your-service.run.app/mcp",
        "--transport",
        "http-only",
        "--header",
        "Authorization:${VERIFYAX_AUTH}"
      ],
      "env": {
        "VERIFYAX_AUTH": "Bearer sk-ver-api-..."
      }
    }
  }
}
```

Use `--transport http-only` because this server speaks Streamable HTTP only (no legacy SSE).

You can also use `"X-VerifyAX-API-Key": "sk-ver-api-..."` instead of `Authorization`. The deployed server does not need `VERIFYAX_API_KEY` in its environment — each client supplies their own key.

See [`deploy/gcp/README.md`](../../deploy/gcp/README.md) for Cloud Run deployment.

Restart the client, then try: _“List the skill tags I can use for an interview scenario.”_

## Running locally

Build once: `pnpm build` from the monorepo root.

All commands below are run from the monorepo root:

| Mode                | Command                                                       | API key                                                |
| ------------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| **stdio**           | `VERIFYAX_API_KEY=... node packages/mcp-server/dist/index.js` | Server env (`VERIFYAX_API_KEY`)                        |
| **Streamable HTTP** | `pnpm --filter @verifyax/mcp-server start:dev`                | Client header on connect (`Authorization: Bearer ...`) |

HTTP server listens on `127.0.0.1:8080` by default (`HOST`, `PORT` override). Endpoints:

- Streamable HTTP: `POST/GET/DELETE /mcp`
- Health: `GET /health`

**MCP Inspector (stdio):**

First, ensure you have built the server by running `pnpm build` from the monorepo root.

To run the inspector against a specific environment, set `VERIFYAX_API_KEY` in the matching `.env.*` file. The `inspect*` scripts load that file with dotenv (`--override`, so file values win over shell `VERIFYAX_*` prefixes) and forward `VERIFYAX_*` variables to Inspector via `-e` (required — Inspector does not pass your shell env to the spawned stdio server). See [debugging-mcp-inspector.md](../../docs/debugging-mcp-inspector.md).

```bash
pnpm --filter @verifyax/mcp-server inspect       # .env.prod
pnpm --filter @verifyax/mcp-server inspect:dev   # .env.dev
pnpm --filter @verifyax/mcp-server inspect:test  # .env.test
```

**MCP Inspector (Streamable HTTP)** — start the HTTP server in the desired environment (e.g., `pnpm --filter @verifyax/mcp-server start:dev`), then connect with your API key in the Authorization header.

## Environments

The published npm package is pre-configured to connect only to the production VerifyAX API (`console.verifyax.com`).

For local development and testing of new changes on the server, you can configure the server to run against different VerifyAX environments (e.g., development, testing) using `.env` files.

- `.env.dev`: For the development environment.
- `.env.test`: For the testing environment.
- `.env.prod`: For the production environment.

An `.env.example` file is provided to show the available configuration options. You can copy it to create your own `.env.*` files. These files are not committed to git and are not included in the published package.

The following scripts are available to run the server in different modes from the root of the project:

| Command                                           | Description                                    |
| ------------------------------------------------- | ---------------------------------------------- |
| `pnpm --filter @verifyax/mcp-server start`        | HTTP server in **production** mode.            |
| `pnpm --filter @verifyax/mcp-server start:dev`    | HTTP server in **development** mode.           |
| `pnpm --filter @verifyax/mcp-server start:test`   | HTTP server in **testing** mode.               |
| `pnpm --filter @verifyax/mcp-server inspect`      | MCP Inspector (stdio) in **production** mode.  |
| `pnpm --filter @verifyax/mcp-server inspect:dev`  | MCP Inspector (stdio) in **development** mode. |
| `pnpm --filter @verifyax/mcp-server inspect:test` | MCP Inspector (stdio) in **testing** mode.     |

These scripts use `scripts/run-with-env-file.mjs`, which refuses to start when a required `.env.*` file is missing or still points at production. `start:dev` / `start:test` / `inspect:dev` / `inspect:test` set `VERIFYAX_MCP_TARGET_ENV`, and the server aborts at startup if non-production base URLs are not configured.

## Configuration

| Env var                      | Required   | Description                                                                                                                                                                                                                                                                                |
| ---------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `VERIFYAX_API_KEY`           | stdio only | Your VerifyAX API key for the stdio entry point.                                                                                                                                                                                                                                           |
| `VERIFYAX_MCP_LOG_LEVEL`     | no         | `debug` \| `info` (default) \| `warn` \| `error` \| `silent`. Logs go to stderr. At `info`, each tool call logs its name, a stable fingerprint of the calling API key (never the key itself), whether it succeeded, and how long it took. Failures still emit the existing error log line. |
| `VERIFYAX_BASE_URL`          | no         | Override the API base (for self-hosting/testing. Monorepo devs typically use convenience scripts).                                                                                                                                                                                         |
| `VERIFYAX_WEB_BASE_URL`      | no         | Override the tag-catalogue base (for self-hosting/testing).                                                                                                                                                                                                                                |
| `HOST`                       | no         | Bind address for HTTP server (default `127.0.0.1`; use `0.0.0.0` on Cloud Run).                                                                                                                                                                                                            |
| `PORT`                       | no         | HTTP port (default `8080`).                                                                                                                                                                                                                                                                |
| `VERIFYAX_MCP_TARGET_ENV`    | no         | Set by convenience scripts (`production` \| `development` \| `testing`). When `development` or `testing`, non-production `VERIFYAX_*_BASE_URL` values are required.                                                                                                                        |
| `VERIFYAX_MCP_ALLOWED_HOSTS` | no         | Comma-separated Host header allowlist (DNS rebinding protection when binding `0.0.0.0`).                                                                                                                                                                                                   |

## Tools

The full v1.2 catalogue of 17 tools:

| Tool                      | Description                                                             | Long-running |
| ------------------------- | ----------------------------------------------------------------------- | ------------ |
| `list_compatible_tags`    | Full filtered skill-tag catalogue for a scenario type.                  | no           |
| `recommend_scenario_tags` | Workbench-style ranked tag suggestions (context and/or agent).          | no           |
| `search_scenario_tags`    | Embedding similarity tag search by query (no LLM).                      | no           |
| `register_agent`          | Registers an agent (A2A or API); verifies the A2A card before creating. | no           |
| `list_agents`             | Lists registered agents, optionally filtered by type.                   | no           |
| `delete_agent`            | Permanently deletes an agent by uuid.                                   | no           |
| `generate_scenario`       | Generates a scenario; returns an MCP task or blocks until finished.     | **tasks**    |
| `list_scenarios`          | Lists scenarios, optionally filtered by type/status.                    | no           |
| `get_scenario`            | Fetches one scenario by uuid for reuse before costing or evaluation.    | no           |
| `delete_scenario`         | Permanently deletes a scenario by uuid.                                 | no           |
| `evaluate_agent`          | Runs and evaluates an agent end to end; returns an MCP task or blocks.  | **tasks**    |
| `list_recent_runs`        | Lists recent simulation runs, optionally filtered.                      | no           |
| `get_run_details`         | Fetches a run plus its evaluation when available.                       | no           |
| `get_evaluation_report`   | Fetches the evaluation report for a run (scores, no transcript).        | no           |
| `get_run_output`          | Fetches run dialogue output with a default size cap.                    | no           |
| `get_usage_summary`       | Summarizes usage events (counts by area, total USD spend).              | no           |
| `preview_run_cost`        | Estimates the credit cost of a run before triggering it.                | no           |

Long-running tools advertise MCP Tasks (`execution.taskSupport: optional`). Task-capable clients
receive a pollable handle immediately; others block until completion (typically 30s–30min for
evaluate). Task state lives in memory for the server process or HTTP session.

Clients that do not poll MCP tasks (for example Google ADK `McpToolset`) still use blocking
`evaluate_agent` and `generate_scenario` in a single HTTP request. Optional start/status/cancel
simulation tools are not in 0.4.0; they ship only if production timeouts require splitting long runs.

## Privacy

No telemetry. The server talks only to the VerifyAX API using your key. Logs are written to
stderr and stay on your machine.

## License

Apache-2.0.
