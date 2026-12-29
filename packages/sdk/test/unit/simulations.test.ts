import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { JobFailedError, VerifyaxError } from '../../src/index.js';
import { API_BASE, server } from '../server.js';
import { makeClient } from '../helpers.js';

describe('simulations', () => {
  it('previews credits', async () => {
    server.use(
      http.post(`${API_BASE}/engine/workspace-credit-preview`, () =>
        HttpResponse.json({ balance: 100, newRunEstimatedCredits: 7 })
      )
    );

    const preview = await makeClient().simulations.creditPreview({
      mode: 'scenario_run',
      scenario_uuid: 'scn-1',
    });

    expect(preview.newRunEstimatedCredits).toBe(7);
  });

  it('previews generation cost without a scenario_uuid', async () => {
    let received: unknown;
    server.use(
      http.post(`${API_BASE}/engine/workspace-credit-preview`, async ({ request }) => {
        received = await request.json();
        return HttpResponse.json({ newRunEstimatedCredits: 3 });
      })
    );

    // scenario_generation mode does not require scenario_uuid.
    const preview = await makeClient().simulations.creditPreview({ mode: 'scenario_generation' });

    expect(preview.newRunEstimatedCredits).toBe(3);
    expect(received).toEqual({ mode: 'scenario_generation' });
  });

  it('triggers a run and returns the simulation uuid', async () => {
    server.use(
      http.post(`${API_BASE}/engine/simulate/scenario`, () =>
        HttpResponse.json({ simulation_uuid: 'run-1', evaluation_job_uuid: 'eval-1' })
      )
    );

    const result = await makeClient().simulations.simulate({
      scenario_uuid: 'scn-1',
      agent_uuid: 'agt-1',
      evaluate_on_complete: true,
    });

    expect(result.simulation_uuid).toBe('run-1');
  });

  it('waitForRun polls until COMPLETED', async () => {
    const statuses = ['CREATED', 'IN_PROGRESS', 'COMPLETED'];
    let call = 0;
    server.use(
      http.get(`${API_BASE}/simulations/run-1`, () => {
        const status = statuses[Math.min(call, statuses.length - 1)];
        call += 1;
        return HttpResponse.json({ uuid: 'run-1', status });
      })
    );

    const run = await makeClient().simulations.waitForRun('run-1', { intervalMs: 1 });

    expect(run.status).toBe('COMPLETED');
  });

  it('waitForRun throws JobFailedError on FAILED', async () => {
    server.use(
      http.get(`${API_BASE}/simulations/run-2`, () =>
        HttpResponse.json({ uuid: 'run-2', status: 'FAILED' })
      )
    );

    await expect(
      makeClient().simulations.waitForRun('run-2', { intervalMs: 1 })
    ).rejects.toBeInstanceOf(JobFailedError);
  });

  it('lists runs filtered by status and agent', async () => {
    let seenUrl = '';
    server.use(
      http.get(`${API_BASE}/simulations`, ({ request }) => {
        seenUrl = request.url;
        return HttpResponse.json({
          items: [{ uuid: 'run-1', status: 'COMPLETED' }],
          total: 1,
          limit: 100,
          offset: 0,
        });
      })
    );

    const runs = await makeClient().simulations.list({ status: 'COMPLETED', agent_uuid: 'agt-1' });

    expect(runs).toHaveLength(1);
    expect(runs[0].uuid).toBe('run-1');
    expect(seenUrl).toContain('status=COMPLETED');
    expect(seenUrl).toContain('agent_uuid=agt-1');
  });

  it('cancels and deletes a run', async () => {
    server.use(
      http.post(
        `${API_BASE}/simulations/run-1/cancel`,
        () => new HttpResponse(null, { status: 204 })
      ),
      http.delete(`${API_BASE}/simulations/run-1`, () => new HttpResponse(null, { status: 204 }))
    );

    const client = makeClient();
    await expect(client.simulations.cancel('run-1')).resolves.toBeUndefined();
    await expect(client.simulations.delete('run-1')).resolves.toBeUndefined();
  });

  it('fetches evaluation results by job uuid', async () => {
    const served = {
      uuid: 'eval-1',
      simulation_uuid: 'run-1',
      current_status: 'COMPLETED',
      evaluation: {
        executive_summary: 'The agent completed the interview.',
        skills: [
          {
            tag: 'clarity',
            grade_label: 'pass',
            grade_color: '#2e7d32',
            evaluations: [{ verdict: 'correct', question: 'What is 2+2?', answer: '4' }],
          },
        ],
      },
    };
    server.use(
      http.get(`${API_BASE}/simulations/evaluations/eval-1`, () => HttpResponse.json(served))
    );

    const evaluation = await makeClient().simulations.getEvaluation('eval-1');
    expect(evaluation).toMatchObject({
      current_status: 'COMPLETED',
      evaluation: {
        skills: [{ tag: 'clarity', grade_label: 'pass', grade_color: '#2e7d32' }],
      },
    });
    expect(evaluation).not.toHaveProperty('overall_score');
  });

  it('unwraps the evaluation report envelope on success', async () => {
    server.use(
      http.get(`${API_BASE}/simulations/run-1/evaluation`, () =>
        HttpResponse.json({
          success: true,
          data: {
            current_status: 'COMPLETED',
            evaluation: {
              executive_summary: 'The agent completed the interview.',
              skills: [{ tag: 'clarity', grade_label: 'weak', grade_color: '#ed6c02' }],
            },
          },
        })
      )
    );

    const report = await makeClient().simulations.getEvaluationReport('run-1');
    expect(report).toMatchObject({
      current_status: 'COMPLETED',
      evaluation: {
        skills: [{ tag: 'clarity', grade_label: 'weak', grade_color: '#ed6c02' }],
      },
    });
    expect(report).not.toHaveProperty('overall_score');
  });

  it('throws when the evaluation report envelope has no payload', async () => {
    server.use(
      http.get(`${API_BASE}/simulations/run-1/evaluation`, () =>
        HttpResponse.json({ success: false })
      )
    );

    await expect(makeClient().simulations.getEvaluationReport('run-1')).rejects.toBeInstanceOf(
      VerifyaxError
    );
  });

  it('throws when the evaluation report envelope omits data despite success', async () => {
    server.use(
      http.get(`${API_BASE}/simulations/run-1/evaluation`, () =>
        HttpResponse.json({ success: true })
      )
    );

    await expect(makeClient().simulations.getEvaluationReport('run-1')).rejects.toBeInstanceOf(
      VerifyaxError
    );
  });

  it('fetches run output', async () => {
    const served = {
      id: 'run-1',
      name: 'interview run',
      outcome: 'completed',
      reason: null,
      started_at: '2026-12-01T00:00:00Z',
      completed_at: '2026-12-01T00:01:00Z',
      duration_seconds: 60,
      total_messages: 2,
      history: {
        entries: [
          {
            index: 0,
            transcript_index: 0,
            timestamp: '2026-12-01T00:00:10Z',
            kind: 'message',
            transcript_entry: {
              timestamp: '2026-12-01T00:00:10Z',
              from_agent: 'npc',
              to_agent: 'agent',
              content: 'Hello',
              files: [],
            },
          },
        ],
      },
    };
    server.use(http.get(`${API_BASE}/simulations/run-1/output`, () => HttpResponse.json(served)));

    const output = await makeClient().simulations.getOutput('run-1');
    expect(output).toMatchObject({
      id: 'run-1',
      outcome: 'completed',
      total_messages: 2,
      history: {
        entries: [
          {
            index: 0,
            kind: 'message',
            transcript_entry: { from_agent: 'npc', to_agent: 'agent', content: 'Hello' },
          },
        ],
      },
    });
    expect(output).not.toHaveProperty('rounds');
    expect(output).not.toHaveProperty('input');
    expect(output).not.toHaveProperty('usage');
  });

  it('downloads a binary run artifact as raw bytes', async () => {
    let seenUrl = '';
    server.use(
      http.get(`${API_BASE}/simulations/run-1/files`, ({ request }) => {
        seenUrl = request.url;
        return new HttpResponse(new Uint8Array([1, 2, 3, 4]), {
          headers: { 'content-type': 'application/octet-stream' },
        });
      })
    );

    const bytes = await makeClient().simulations.downloadFile('run-1', 'files/messages/1.pdf');

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
    expect(seenUrl).toContain('path=files%2Fmessages%2F1.pdf');
  });

  it('lists runs for a scenario', async () => {
    server.use(
      http.get(`${API_BASE}/simulations/scenarios/scn-1`, () =>
        HttpResponse.json([{ uuid: 'run-1', status: 'COMPLETED' }])
      )
    );

    expect(await makeClient().simulations.listForScenario('scn-1')).toHaveLength(1);
  });
});
