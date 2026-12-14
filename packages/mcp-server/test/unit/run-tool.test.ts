import { AuthError, VerifyaxClient } from '@verifyax/sdk';
import { describe, expect, it } from 'vitest';
import { toolCallKeyFingerprint } from '../../src/api-key-fingerprint.js';
import { createLogger } from '../../src/logging.js';
import type { ToolContext } from '../../src/tools/context.js';
import { runTool } from '../../src/tools/result.js';

const TOOL = 'list_agents';
const API_KEY = 'sk-ver-api-run-tool-test';

function capturingContext(level: 'info' | 'silent' = 'info'): {
  ctx: ToolContext;
  lines: string[];
} {
  const lines: string[] = [];
  const ctx: ToolContext = {
    client: new VerifyaxClient({
      apiKey: API_KEY,
      baseUrl: 'https://api.test/api/v1',
      maxRetries: 0,
      fetch: async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    }),
    logger: createLogger({ level, write: (line) => lines.push(line) }),
    apiKeyFingerprint: toolCallKeyFingerprint(API_KEY),
  };
  return { ctx, lines };
}

function parseLines(lines: string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('runTool audit logging', () => {
  it('logs success at info without the raw API key', async () => {
    const { ctx, lines } = capturingContext();
    const result = await runTool(ctx, TOOL, async () => ({ count: 0 }));
    expect(result.isError).not.toBe(true);
    const entries = parseLines(lines);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.level).toBe('info');
    expect(entries[0]?.msg).toBe('tool call');
    expect(entries[0]?.tool).toBe(TOOL);
    expect(entries[0]?.success).toBe(true);
    expect(entries[0]?.key_fingerprint).toBe(toolCallKeyFingerprint(API_KEY));
    expect(typeof entries[0]?.duration_ms).toBe('number');
    expect(JSON.stringify(entries)).not.toContain(API_KEY);
  });

  it('logs error line and info with success false on failure', async () => {
    const { ctx, lines } = capturingContext();
    const result = await runTool(ctx, TOOL, async () => {
      throw new AuthError('bad key');
    });
    expect(result.isError).toBe(true);
    const entries = parseLines(lines);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.level).toBe('error');
    expect(entries[0]?.msg).toBe(`${TOOL} failed`);
    expect(entries[1]?.level).toBe('info');
    expect(entries[1]?.msg).toBe('tool call');
    expect(entries[1]?.success).toBe(false);
    expect(JSON.stringify(entries)).not.toContain(API_KEY);
  });
});
