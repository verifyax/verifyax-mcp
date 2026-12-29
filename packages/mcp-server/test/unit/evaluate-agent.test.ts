import { describe, expect, it } from 'vitest';
import {
  createEvaluateAgentHandler,
  evaluatePollTimeoutMs,
} from '../../src/tools/evaluate-agent.js';
import { payloadOf, stubContext } from './helpers.js';

/** Public evaluation job payload: report fields, skill labels, rows, steps, summaries, errors. */
const servedEvaluationJob = {
  uuid: 'eval-1',
  simulation_uuid: 'r1',
  current_status: 'COMPLETED',
  evaluation: {
    executive_summary: 'The agent handled the request clearly.',
    improvements_summary: 'Confirm the caller’s request before closing.',
    improvements: [
      { tag: 'empathy', suggestions: ['Acknowledge the caller before offering options.'] },
    ],
    skills: [
      {
        tag: 'empathy',
        grade_label: 'Proficient',
        grade_color: '#2f9e44',
        evaluations: [
          {
            verdict: 'correct',
            question: 'Did the agent acknowledge the caller?',
            answer: 'Yes, the agent greeted the caller and asked how to help.',
            grade_label: 'Proficient',
            grade_color: '#2f9e44',
          },
        ],
      },
    ],
    steps: [
      {
        step_id: 'step-1',
        title: 'Greet the caller',
        summary: 'The agent greeted the caller and asked how to help.',
        transcript: [
          {
            sender: 'npc',
            receiver: 'agent',
            text: 'Hello, I need help with my order.',
            time: '2026-12-01T00:00:00Z',
          },
        ],
      },
    ],
    errors: [],
  },
};

describe('evaluate_agent', () => {
  it('scales poll timeout with timeout_minutes', () => {
    expect(evaluatePollTimeoutMs(undefined)).toBe(600_000);
    expect(evaluatePollTimeoutMs(60)).toBe(60 * 60_000 + 300_000);
    expect(evaluatePollTimeoutMs(240)).toBe(240 * 60_000 + 300_000);
  });

  it('runs the full pipeline and returns the evaluation', async () => {
    const { ctx } = stubContext([
      { method: 'POST', match: 'workspace-credit-preview', body: { newRunEstimatedCredits: 7 } },
      {
        method: 'POST',
        match: 'engine/simulate/scenario',
        body: { simulation_uuid: 'r1', evaluation_job_uuid: 'eval-1' },
      },
      // Order matters: the evaluations route must precede the generic run route.
      { method: 'GET', match: '/simulations/evaluations/', body: servedEvaluationJob },
      { method: 'GET', match: '/simulations/r1', body: { uuid: 'r1', status: 'COMPLETED' } },
      {
        method: 'GET',
        match: '/jobs/eval-1',
        body: { uuid: 'eval-1', current_status: 'COMPLETED' },
      },
    ]);
    const payload = payloadOf<{
      success: boolean;
      simulation_uuid: string;
      run_status: string;
      credits_estimate: number;
      evaluation: typeof servedEvaluationJob;
    }>(await createEvaluateAgentHandler(ctx)({ agent_uuid: 'a1', scenario_uuid: 's1' }));

    expect(payload.success).toBe(true);
    expect(payload.simulation_uuid).toBe('r1');
    expect(payload.run_status).toBe('COMPLETED');
    expect(payload.credits_estimate).toBe(7);
    expect(payload.evaluation).toEqual(servedEvaluationJob);
    expect(payload.evaluation.evaluation.skills[0]?.grade_label).toBe('Proficient');
    expect(payload.evaluation.evaluation).not.toHaveProperty('overall_score');
  });

  it('surfaces a FAILED run as a structured error', async () => {
    const { ctx } = stubContext([
      { method: 'POST', match: 'workspace-credit-preview', body: { newRunEstimatedCredits: 7 } },
      { method: 'POST', match: 'engine/simulate/scenario', body: { simulation_uuid: 'r2' } },
      { method: 'GET', match: '/simulations/r2', body: { uuid: 'r2', status: 'FAILED' } },
    ]);
    const result = await createEvaluateAgentHandler(ctx)({ agent_uuid: 'a1', scenario_uuid: 's1' });
    expect(result.isError).toBe(true);
    expect(payloadOf<{ success: boolean }>(result).success).toBe(false);
  });

  it('resolves the evaluation job from evaluation_jobs[] when the scalar is absent', async () => {
    const { ctx } = stubContext([
      { method: 'POST', match: 'workspace-credit-preview', body: { newRunEstimatedCredits: 7 } },
      // Neither the simulate response nor the run carries a scalar evaluation_job_uuid.
      { method: 'POST', match: 'engine/simulate/scenario', body: { simulation_uuid: 'r1' } },
      { method: 'GET', match: '/simulations/evaluations/', body: servedEvaluationJob },
      {
        method: 'GET',
        match: '/jobs/eval-9',
        body: { uuid: 'eval-9', current_status: 'COMPLETED' },
      },
      {
        method: 'GET',
        match: '/simulations/r1',
        body: {
          uuid: 'r1',
          status: 'COMPLETED',
          evaluation_jobs: [{ uuid: 'eval-0' }, { uuid: 'eval-9' }],
        },
      },
    ]);
    const payload = payloadOf<{ success: boolean; evaluation: typeof servedEvaluationJob }>(
      await createEvaluateAgentHandler(ctx)({ agent_uuid: 'a1', scenario_uuid: 's1' })
    );
    expect(payload.success).toBe(true);
    expect(payload.evaluation).toEqual(servedEvaluationJob);
    expect(payload.evaluation.evaluation.skills[0]?.grade_label).toBe('Proficient');
  });

  it('fails explicitly when the run completes but no evaluation can be started', async () => {
    const { ctx } = stubContext([
      { method: 'POST', match: 'workspace-credit-preview', body: { newRunEstimatedCredits: 7 } },
      { method: 'POST', match: 'engine/simulate/scenario', body: { simulation_uuid: 'r5' } },
      { method: 'GET', match: '/simulations/r5', body: { uuid: 'r5', status: 'COMPLETED' } },
    ]);
    const result = await createEvaluateAgentHandler(ctx)({ agent_uuid: 'a1', scenario_uuid: 's1' });
    expect(result.isError).toBe(true);
    const payload = payloadOf<{ success: boolean; reason: string }>(result);
    expect(payload.success).toBe(false);
    expect(payload.reason).toMatch(/no evaluation could be started/i);
  });

  it('forwards timeout_minutes to simulate and credit preview', async () => {
    const { ctx, calls } = stubContext([
      { method: 'POST', match: 'workspace-credit-preview', body: { newRunEstimatedCredits: 7 } },
      {
        method: 'POST',
        match: 'engine/simulate/scenario',
        body: { simulation_uuid: 'r1', evaluation_job_uuid: 'eval-1' },
      },
      { method: 'GET', match: '/simulations/evaluations/', body: servedEvaluationJob },
      { method: 'GET', match: '/simulations/r1', body: { uuid: 'r1', status: 'COMPLETED' } },
      {
        method: 'GET',
        match: '/jobs/eval-1',
        body: { uuid: 'eval-1', current_status: 'COMPLETED' },
      },
    ]);
    await createEvaluateAgentHandler(ctx)({
      agent_uuid: 'a1',
      scenario_uuid: 's1',
      timeout_minutes: 60,
    });
    expect(calls[0]?.body).toMatchObject({ timeout_minutes: 60 });
    expect(calls[1]?.body).toMatchObject({ timeout_minutes: 60 });
  });

  it('defaults num_runs to 1 on the credit preview but not on simulate', async () => {
    const { ctx, calls } = stubContext([
      { method: 'POST', match: 'workspace-credit-preview', body: { newRunEstimatedCredits: 7 } },
      {
        method: 'POST',
        match: 'engine/simulate/scenario',
        body: { simulation_uuid: 'r1', evaluation_job_uuid: 'eval-1' },
      },
      { method: 'GET', match: '/simulations/evaluations/', body: servedEvaluationJob },
      { method: 'GET', match: '/simulations/r1', body: { uuid: 'r1', status: 'COMPLETED' } },
      {
        method: 'GET',
        match: '/jobs/eval-1',
        body: { uuid: 'eval-1', current_status: 'COMPLETED' },
      },
    ]);
    const payload = payloadOf<{ success: boolean; credits_estimate: number }>(
      await createEvaluateAgentHandler(ctx)({ agent_uuid: 'a1', scenario_uuid: 's1' })
    );
    expect(payload.success).toBe(true);
    expect(payload.credits_estimate).toBe(7);
    expect(calls[0]?.body).toMatchObject({ mode: 'scenario_run', num_runs: 1 });
    expect(calls[1]?.body).not.toHaveProperty('num_runs');
  });
});
