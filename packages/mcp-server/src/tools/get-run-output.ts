import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RunOutput } from '@verifyax/sdk';
import { z } from 'zod';
import type { ToolContext } from './context.js';
import { runTool } from './result.js';

const NAME = 'get_run_output';

const DEFAULT_MAX_CHARS = 12_000;
const HARD_MAX_CHARS = 32_000;

const DESCRIPTION =
  'Fetches the served conversation for a simulation run by its uuid. Read-only. Returns the run’s ' +
  'outcome, timing, and history.entries turns, excerpted to a default cap of 12000 characters so a ' +
  'full run does not overflow context; optional max_chars overrides the cap (up to 32000). Reports ' +
  'truncated, turns_included, and turns_omitted when turns are left out. Use get_evaluation_report ' +
  'for skill grade_labels without the conversation.';

const inputObject = z.object({
  simulation_uuid: z.string().describe('The simulation run’s uuid.'),
  max_chars: z
    .number()
    .int()
    .positive()
    .max(HARD_MAX_CHARS)
    .optional()
    .describe(
      `Maximum characters to return (default ${String(DEFAULT_MAX_CHARS)}, max ${String(HARD_MAX_CHARS)}).`
    ),
});
type Input = z.infer<typeof inputObject>;
const inputSchema = inputObject.shape;

const RUN_METADATA_KEYS = [
  'id',
  'name',
  'outcome',
  'reason',
  'started_at',
  'completed_at',
  'duration_seconds',
  'total_messages',
] as const;

const HISTORY_ENTRY_KEYS = ['index', 'transcript_index', 'timestamp', 'kind'] as const;

const TRANSCRIPT_ENTRY_KEYS = ['timestamp', 'from_agent', 'to_agent', 'content', 'files'] as const;

const SYSTEM_PARTICIPANT = 'system';

type ConversationKind = 'history' | 'legacy';

interface Conversation {
  kind: ConversationKind;
  turns: unknown[];
  metadata: Record<string, unknown>;
}

interface Excerpt {
  output: unknown;
  truncated: boolean;
  turns_included: number;
  turns_omitted: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSystemParticipant(value: unknown): boolean {
  return typeof value === 'string' && value.toLowerCase() === SYSTEM_PARTICIPANT;
}

function pickKeys(
  source: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of keys) {
    if (key in source) {
      picked[key] = source[key];
    }
  }
  return picked;
}

function isSystemHistoryEntry(entry: unknown): boolean {
  if (!isRecord(entry)) {
    return false;
  }
  const transcript = entry.transcript_entry;
  if (!isRecord(transcript)) {
    return false;
  }
  return (
    transcript.metadata === true ||
    isSystemParticipant(transcript.from_agent) ||
    isSystemParticipant(transcript.to_agent)
  );
}

function isSystemLegacyMessage(message: unknown): boolean {
  if (!isRecord(message)) {
    return false;
  }
  return (
    message.role === SYSTEM_PARTICIPANT ||
    isSystemParticipant(message.from_agent) ||
    isSystemParticipant(message.to_agent) ||
    isSystemParticipant(message.sender) ||
    isSystemParticipant(message.receiver)
  );
}

function pickHistoryEntry(entry: unknown): unknown {
  if (!isRecord(entry)) {
    return entry;
  }
  const picked = pickKeys(entry, HISTORY_ENTRY_KEYS);
  if (isRecord(entry.transcript_entry)) {
    picked.transcript_entry = pickKeys(entry.transcript_entry, TRANSCRIPT_ENTRY_KEYS);
  }
  return picked;
}

function historyEntries(output: RunOutput): unknown[] | null {
  if (!isRecord(output) || !isRecord(output.history) || !Array.isArray(output.history.entries)) {
    return null;
  }
  return output.history.entries
    .filter((entry) => !isSystemHistoryEntry(entry))
    .map((entry) => pickHistoryEntry(entry));
}

function flattenLegacyMessages(output: RunOutput): unknown[] | null {
  if (Array.isArray(output)) {
    if (output.length === 0 || output.every(isRecord)) {
      return output.filter((message) => !isSystemLegacyMessage(message));
    }
    return null;
  }

  if (!isRecord(output)) {
    return null;
  }

  if (Array.isArray(output.messages) && output.messages.every(isRecord)) {
    return output.messages.filter((message) => !isSystemLegacyMessage(message));
  }

  if (Array.isArray(output.rounds)) {
    const flat: unknown[] = [];
    for (const round of output.rounds) {
      if (isRecord(round) && Array.isArray(round.messages)) {
        flat.push(...round.messages.filter((message) => !isSystemLegacyMessage(message)));
      }
    }
    // Keep an empty conversation when every round message was filtered, so the
    // raw payload (system turns, input, usage, traces) is not returned.
    return flat;
  }

  return null;
}

function pickConversation(output: RunOutput): Conversation | null {
  const entries = historyEntries(output);
  if (entries !== null) {
    return {
      kind: 'history',
      turns: entries,
      metadata: isRecord(output) ? pickKeys(output, RUN_METADATA_KEYS) : {},
    };
  }

  const messages = flattenLegacyMessages(output);
  if (messages !== null) {
    return { kind: 'legacy', turns: messages, metadata: {} };
  }

  return null;
}

function wrapConversation(conversation: Conversation, turns: unknown[]): unknown {
  switch (conversation.kind) {
    case 'history':
      return { ...conversation.metadata, history: { entries: turns } };
    case 'legacy':
      return { messages: turns };
    default: {
      const exhaustive: never = conversation.kind;
      return exhaustive;
    }
  }
}

function excerptConversation(conversation: Conversation, maxChars: number): Excerpt | null {
  const fullOutput = wrapConversation(conversation, conversation.turns);
  const full = JSON.stringify(fullOutput, null, 2);
  if (full.length <= maxChars) {
    return {
      output: fullOutput,
      truncated: false,
      turns_included: conversation.turns.length,
      turns_omitted: 0,
    };
  }

  const included: unknown[] = [];
  for (const turn of conversation.turns) {
    const candidate = wrapConversation(conversation, [...included, turn]);
    if (JSON.stringify(candidate, null, 2).length > maxChars) {
      if (included.length === 0) {
        return null;
      }
      return {
        output: wrapConversation(conversation, included),
        truncated: true,
        turns_included: included.length,
        turns_omitted: conversation.turns.length - included.length,
      };
    }
    included.push(turn);
  }

  const output = wrapConversation(conversation, included);
  if (JSON.stringify(output, null, 2).length > maxChars) {
    return null;
  }

  return {
    output,
    truncated: false,
    turns_included: included.length,
    turns_omitted: 0,
  };
}

function serializedLength(value: unknown): number {
  return JSON.stringify(value, null, 2).length;
}

function cappedConversationResult(
  conversation: Conversation,
  turns: unknown[],
  maxChars: number,
  turnsOmitted: number
): Record<string, unknown> {
  const output = wrapConversation(conversation, turns);
  if (serializedLength(output) <= maxChars) {
    return conversationResult(
      {
        output,
        truncated: turnsOmitted > 0,
        turns_included: turns.length,
        turns_omitted: turnsOmitted,
      },
      maxChars
    );
  }

  return {
    ...jsonTruncationResult(output, maxChars),
    turns_included: turns.length,
    turns_omitted: turnsOmitted,
  };
}

function omittedTurnsNote(turnsOmitted: number): string {
  const noun = turnsOmitted === 1 ? 'turn' : 'turns';
  return (
    `Omitted ${String(turnsOmitted)} later conversation ${noun}. ` +
    'Call again with a higher max_chars (up to 32000) to include more of the conversation.'
  );
}

function jsonTruncationResult(output: unknown, maxChars: number): Record<string, unknown> {
  const full = JSON.stringify(output, null, 2);
  if (full.length <= maxChars) {
    return {
      simulation_output: output,
      truncated: false,
      max_chars: maxChars,
    };
  }
  return {
    simulation_output: full.slice(0, maxChars),
    truncated: true,
    max_chars: maxChars,
    truncation_note:
      'Output was truncated as pretty-printed JSON; call again with a higher max_chars (up to 32000) to recover omitted content, or use get_run_details for run metadata.',
    omitted_chars: full.length - maxChars,
  };
}

function conversationResult(excerpt: Excerpt, maxChars: number): Record<string, unknown> {
  return {
    simulation_output: excerpt.output,
    truncated: excerpt.truncated,
    max_chars: maxChars,
    turns_included: excerpt.turns_included,
    turns_omitted: excerpt.turns_omitted,
    ...(excerpt.truncated ? { truncation_note: omittedTurnsNote(excerpt.turns_omitted) } : {}),
  };
}

export function shapeRunOutput(output: RunOutput, maxChars: number): Record<string, unknown> {
  const conversation = pickConversation(output);
  if (conversation !== null) {
    const excerpted = excerptConversation(conversation, maxChars);
    if (excerpted !== null) {
      return conversationResult(excerpted, maxChars);
    }

    // A single remaining turn does not fit, or the remaining conversation
    // object itself exceeds max_chars. Keep the allowlisted shape and enforce
    // the cap; never fall back to the raw run payload.
    if (conversation.kind === 'history') {
      return cappedConversationResult(conversation, [], maxChars, conversation.turns.length);
    }

    return {
      ...jsonTruncationResult(wrapConversation(conversation, conversation.turns), maxChars),
      turns_included: 0,
      turns_omitted: conversation.turns.length,
    };
  }

  return jsonTruncationResult(output, maxChars);
}

export function createGetRunOutputHandler(ctx: ToolContext) {
  return (args: Input) =>
    runTool(ctx, NAME, async () => {
      const maxChars = args.max_chars ?? DEFAULT_MAX_CHARS;
      const raw = await ctx.client.simulations.getOutput(args.simulation_uuid);
      return {
        simulation_uuid: args.simulation_uuid,
        ...shapeRunOutput(raw, maxChars),
      };
    });
}

export function registerGetRunOutput(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    NAME,
    {
      title: 'Get run output',
      description: DESCRIPTION,
      inputSchema,
      annotations: { readOnlyHint: true },
    },
    createGetRunOutputHandler(ctx)
  );
}
