import { describe, expect, it } from 'vitest';
import { createGetRunOutputHandler, shapeRunOutput } from '../../src/tools/get-run-output.js';
import { payloadOf, stubContext } from './helpers.js';

function historyEntry(
  index: number,
  content: string,
  fromAgent = 'npc',
  toAgent = 'agent'
): Record<string, unknown> {
  return {
    index,
    transcript_index: index,
    timestamp: `2026-12-29T00:00:0${String(index)}Z`,
    kind: 'message',
    transcript_entry: {
      timestamp: `2026-12-29T00:00:0${String(index)}Z`,
      from_agent: fromAgent,
      to_agent: toAgent,
      content,
      files: [],
    },
  };
}

function serializedOutputLength(output: unknown): number {
  return typeof output === 'string' ? output.length : JSON.stringify(output, null, 2).length;
}

function servedOutput(
  entries: Record<string, unknown>[],
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: 'run-history',
    name: 'Support interview',
    outcome: 'COMPLETED',
    reason: null,
    started_at: '2026-12-29T00:00:00Z',
    completed_at: '2026-12-29T00:01:00Z',
    duration_seconds: 60,
    total_messages: entries.length,
    history: { entries },
    ...extra,
  };
}

describe('shapeRunOutput', () => {
  it('returns a short history.entries conversation with served metadata', () => {
    const shaped = shapeRunOutput(
      servedOutput([historyEntry(0, 'hello'), historyEntry(1, 'hi there', 'agent', 'npc')]),
      12_000
    );

    expect(shaped.truncated).toBe(false);
    expect(shaped.turns_included).toBe(2);
    expect(shaped.turns_omitted).toBe(0);
    expect(shaped.simulation_output).toMatchObject({
      id: 'run-history',
      name: 'Support interview',
      outcome: 'COMPLETED',
      total_messages: 2,
      history: {
        entries: [
          { index: 0, transcript_entry: { content: 'hello', from_agent: 'npc' } },
          { index: 1, transcript_entry: { content: 'hi there', from_agent: 'agent' } },
        ],
      },
    });
  });

  it('excerpts a long history.entries conversation by turn and reports omitted turns', () => {
    const entries = Array.from({ length: 40 }, (_, i) =>
      historyEntry(i, `turn-${String(i)}-${'x'.repeat(200)}`)
    );
    const shaped = shapeRunOutput(servedOutput(entries), 2_500);

    expect(shaped.truncated).toBe(true);
    expect(shaped.turns_included).toBeGreaterThan(0);
    expect(shaped.turns_omitted).toBeGreaterThan(0);
    expect((shaped.turns_included as number) + (shaped.turns_omitted as number)).toBe(40);
    expect(shaped.truncation_note).toContain('later conversation');
    expect(shaped.truncation_note).toContain(String(shaped.turns_omitted));

    const output = shaped.simulation_output as {
      id: string;
      history: { entries: unknown[] };
    };
    expect(output.id).toBe('run-history');
    expect(output.history.entries).toHaveLength(shaped.turns_included as number);
  });

  it('prefers history.entries over a legacy messages payload', () => {
    const shaped = shapeRunOutput(
      servedOutput([historyEntry(0, 'from history')], {
        messages: [{ role: 'user', content: 'from messages' }],
      }),
      12_000
    );

    expect(shaped.turns_included).toBe(1);
    expect(JSON.stringify(shaped.simulation_output)).toContain('from history');
    expect(JSON.stringify(shaped.simulation_output)).not.toContain('from messages');
  });

  it('drops system messages, traces, and engine I/O from a history payload', () => {
    const shaped = shapeRunOutput(
      servedOutput(
        [
          historyEntry(0, 'prompt', 'system', 'agent'),
          historyEntry(1, 'hello'),
          {
            ...historyEntry(2, 'secret'),
            transcript_entry: {
              timestamp: '2026-12-29T00:00:02Z',
              from_agent: 'npc',
              to_agent: 'agent',
              content: 'secret',
              files: [],
              engine_io: { raw: true },
            },
            judge_votes: [{ score: 1 }],
          },
        ],
        {
          traces: [{ event: 'engine' }],
          usage: { tokens: 99 },
          input: { prompt: 'hidden' },
        }
      ),
      12_000
    );

    const serialized = JSON.stringify(shaped.simulation_output);
    expect(shaped.turns_included).toBe(2);
    expect(serialized).toContain('hello');
    expect(serialized).toContain('secret');
    expect(serialized).not.toContain('prompt');
    expect(serialized).not.toContain('engine_io');
    expect(serialized).not.toContain('judge_votes');
    expect(serialized).not.toContain('traces');
    expect(serialized).not.toContain('usage');
    expect(serialized).not.toContain('hidden');
  });

  it('returns full output when under the default cap', () => {
    const shaped = shapeRunOutput({ messages: [{ role: 'user', content: 'hi' }] }, 12_000);
    expect(shaped.truncated).toBe(false);
    expect(shaped.turns_included).toBe(1);
    expect(shaped.turns_omitted).toBe(0);
  });

  it('excerpt message lists with turns omitted', () => {
    const messages = Array.from({ length: 50 }, (_, i) => ({
      role: 'user',
      content: `turn-${String(i)}-${'x'.repeat(200)}`,
    }));
    const shaped = shapeRunOutput({ messages }, 500);
    expect(shaped.truncated).toBe(true);
    expect(shaped.turns_included).toBeGreaterThan(0);
    expect(shaped.turns_omitted).toBeGreaterThan(0);
    expect((shaped.turns_included as number) + (shaped.turns_omitted as number)).toBe(50);
    expect(shaped.truncation_note).toContain('later conversation');
  });

  it('truncates non-message JSON with omitted_chars', () => {
    const shaped = shapeRunOutput({ blob: 'y'.repeat(20_000) }, 100);
    expect(shaped.truncated).toBe(true);
    expect(shaped.omitted_chars).toBeGreaterThan(0);
    expect(shaped.truncation_note).toContain('higher max_chars');
    expect(shaped.truncation_note).not.toContain('smaller max_chars');
  });

  it('flattens rounds[].messages for turn excerpting', () => {
    const shaped = shapeRunOutput(
      {
        rounds: [
          { messages: [{ role: 'a', content: 'one' }] },
          { messages: [{ role: 'b', content: 'two' }] },
        ],
      },
      12_000
    );
    expect(shaped.truncated).toBe(false);
    expect(shaped.turns_included).toBe(2);
  });

  it('keeps history metadata within max_chars when no turn fits', () => {
    const shaped = shapeRunOutput(
      servedOutput([historyEntry(0, 'x'.repeat(500))], {
        name: 'N'.repeat(400),
        reason: 'R'.repeat(400),
      }),
      80
    );

    expect(shaped.truncated).toBe(true);
    expect(shaped.turns_included).toBe(0);
    expect(shaped.turns_omitted).toBe(1);
    expect(serializedOutputLength(shaped.simulation_output)).toBeLessThanOrEqual(80);
    expect(String(shaped.simulation_output)).not.toContain('x'.repeat(20));
  });

  it('marks an oversized empty history conversation as truncated', () => {
    const shaped = shapeRunOutput(
      servedOutput([], {
        name: 'N'.repeat(400),
        reason: 'R'.repeat(400),
      }),
      80
    );

    expect(shaped.truncated).toBe(true);
    expect(serializedOutputLength(shaped.simulation_output)).toBeLessThanOrEqual(80);
  });

  it('returns history metadata when the first turn does not fit but metadata does', () => {
    const shaped = shapeRunOutput(servedOutput([historyEntry(0, 'x'.repeat(500))]), 400);

    expect(shaped.truncated).toBe(true);
    expect(shaped.turns_included).toBe(0);
    expect(shaped.turns_omitted).toBe(1);
    expect(shaped.simulation_output).toMatchObject({
      id: 'run-history',
      history: { entries: [] },
    });
    expect(serializedOutputLength(shaped.simulation_output)).toBeLessThanOrEqual(400);
  });

  it('does not leak raw output when rounds contain only system messages', () => {
    const shaped = shapeRunOutput(
      {
        input: { prompt: 'hidden' },
        usage: { tokens: 9 },
        traces: [{ event: 'engine' }],
        rounds: [
          {
            messages: [
              {
                role: 'system',
                content: 'secret-system',
                from_agent: 'system',
                to_agent: 'agent',
              },
            ],
          },
        ],
      },
      12_000
    );

    const serialized = JSON.stringify(shaped.simulation_output);
    expect(shaped.turns_included).toBe(0);
    expect(serialized).not.toContain('secret-system');
    expect(serialized).not.toContain('hidden');
    expect(serialized).not.toContain('tokens');
    expect(serialized).not.toContain('engine');
  });
});

describe('get_run_output', () => {
  it('fetches a history.entries conversation with the default max_chars cap', async () => {
    const { ctx } = stubContext([
      {
        method: 'GET',
        match: '/simulations/run-history/output',
        body: servedOutput([historyEntry(0, 'hello')]),
      },
    ]);
    const payload = payloadOf<{
      success: boolean;
      max_chars: number;
      truncated: boolean;
      turns_included: number;
      simulation_output: { history: { entries: unknown[] } };
    }>(await createGetRunOutputHandler(ctx)({ simulation_uuid: 'run-history' }));

    expect(payload.success).toBe(true);
    expect(payload.max_chars).toBe(12_000);
    expect(payload.truncated).toBe(false);
    expect(payload.turns_included).toBe(1);
    expect(payload.simulation_output.history.entries).toHaveLength(1);
  });

  it('fetches output with default max_chars cap', async () => {
    const { ctx } = stubContext([
      {
        method: 'GET',
        match: '/simulations/run-1/output',
        body: { messages: [{ role: 'user', content: 'hello' }] },
      },
    ]);
    const payload = payloadOf<{ success: boolean; max_chars: number; truncated: boolean }>(
      await createGetRunOutputHandler(ctx)({ simulation_uuid: 'run-1' })
    );

    expect(payload.success).toBe(true);
    expect(payload.max_chars).toBe(12_000);
    expect(payload.truncated).toBe(false);
  });

  it('honors an explicit max_chars argument', async () => {
    const { ctx } = stubContext([
      {
        method: 'GET',
        match: '/simulations/run-2/output',
        body: { note: 'z'.repeat(500) },
      },
    ]);
    const payload = payloadOf<{ max_chars: number; truncated: boolean }>(
      await createGetRunOutputHandler(ctx)({ simulation_uuid: 'run-2', max_chars: 80 })
    );

    expect(payload.max_chars).toBe(80);
    expect(payload.truncated).toBe(true);
  });

  it('returns structured not found for an unknown run', async () => {
    const { ctx } = stubContext([
      {
        method: 'GET',
        match: '/simulations/missing/output',
        status: 404,
        body: { message: 'not found' },
      },
    ]);
    const payload = payloadOf<{ success: boolean; reason: string }>(
      await createGetRunOutputHandler(ctx)({ simulation_uuid: 'missing' })
    );

    expect(payload.success).toBe(false);
    expect(payload.reason).toContain('Not found');
  });
});
