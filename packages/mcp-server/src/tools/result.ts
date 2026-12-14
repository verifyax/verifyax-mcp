import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { translateError, type ToolError } from '../error-translation.js';
import type { ToolContext } from './context.js';

/** Info audit line for one completed tool invocation (success or failure). */
export function logToolCall(
  ctx: ToolContext,
  tool: string,
  success: boolean,
  startedAtMs: number
): void {
  const duration_ms = Math.max(0, Math.round(performance.now() - startedAtMs));
  ctx.logger.info('tool call', {
    tool,
    key_fingerprint: ctx.apiKeyFingerprint,
    success,
    duration_ms,
  });
}

/**
 * Serialize a tool payload into an MCP tool result. Payloads are JSON so Claude
 * can read structured data; `isError` flags failures (the payload is the
 * structured `{ success: false, ... }` shape from error-translation).
 */
export function toolResult(payload: unknown, isError = false): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    isError,
  };
}

/**
 * Run a tool body, wrapping success as `{ success: true, ...data }` and any
 * thrown SDK error as a structured `{ success: false, ... }` tool error. Keeps
 * raw exceptions from ever escaping into MCP output (CLAUDE.md decision 6).
 */
export async function runTool(
  ctx: ToolContext,
  toolName: string,
  body: () => Promise<Record<string, unknown>>,
  translate: (error: unknown) => ToolError = translateError
): Promise<CallToolResult> {
  const startedAtMs = performance.now();
  try {
    const data = await body();
    const result = toolResult({ success: true, ...data });
    logToolCall(ctx, toolName, true, startedAtMs);
    return result;
  } catch (error) {
    ctx.logger.error(`${toolName} failed`, {
      error: error instanceof Error ? error.message : String(error),
    });
    logToolCall(ctx, toolName, false, startedAtMs);
    return toolResult(translate(error), true);
  }
}
