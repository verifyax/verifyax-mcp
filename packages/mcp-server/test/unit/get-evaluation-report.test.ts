import { describe, expect, it } from 'vitest';
import { createGetEvaluationReportHandler } from '../../src/tools/get-evaluation-report.js';
import { payloadOf, stubContext } from './helpers.js';

/** Public evaluation document: skill labels, rows, steps with transcripts, summaries, errors. */
const servedEvaluationDocument = {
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
};

describe('get_evaluation_report', () => {
  it('returns the unwrapped evaluation report payload', async () => {
    const { ctx } = stubContext([
      {
        method: 'GET',
        match: '/simulations/run-1/evaluation',
        body: {
          success: true,
          data: {
            uuid: 'eval-1',
            simulation_uuid: 'run-1',
            current_status: 'COMPLETED',
            evaluation: servedEvaluationDocument,
            user_uuid: 'user-hidden',
          },
        },
      },
    ]);
    const payload = payloadOf<{
      success: boolean;
      report: {
        current_status: string;
        evaluation: typeof servedEvaluationDocument;
        user_uuid?: string;
      };
    }>(await createGetEvaluationReportHandler(ctx)({ simulation_uuid: 'run-1' }));

    expect(payload.success).toBe(true);
    expect(payload.report.current_status).toBe('COMPLETED');
    expect(payload.report.evaluation).toEqual(servedEvaluationDocument);
    expect(payload.report.evaluation.skills[0]?.grade_label).toBe('Proficient');
    expect(payload.report.evaluation).not.toHaveProperty('overall_score');
    expect(payload.report.user_uuid).toBeUndefined();
  });

  it('returns structured not found for an unknown run', async () => {
    const { ctx } = stubContext([
      {
        method: 'GET',
        match: '/simulations/missing/evaluation',
        status: 404,
        body: { message: 'Simulation not found' },
      },
    ]);
    const payload = payloadOf<{ success: boolean; reason: string; suggested_fix?: string }>(
      await createGetEvaluationReportHandler(ctx)({ simulation_uuid: 'missing' })
    );

    expect(payload.success).toBe(false);
    expect(payload.reason).toContain('Not found');
    expect(payload.suggested_fix).toBeTruthy();
  });

  it('returns suggested_fix when the report is not ready yet', async () => {
    const { ctx } = stubContext([
      {
        method: 'GET',
        match: '/simulations/run-2/evaluation',
        body: { success: false },
      },
    ]);
    const payload = payloadOf<{ success: boolean; reason: string; suggested_fix?: string }>(
      await createGetEvaluationReportHandler(ctx)({ simulation_uuid: 'run-2' })
    );

    expect(payload.success).toBe(false);
    expect(payload.reason).toContain('not available yet');
    expect(payload.suggested_fix).toContain('get_evaluation_report');
    expect(payload.suggested_fix).toContain('get_run_details');
  });
});
