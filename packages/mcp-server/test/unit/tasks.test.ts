import type { Request } from '@modelcontextprotocol/sdk/types.js';
import { VerifyaxClient } from '@verifyax/sdk';
import { describe, expect, it, vi } from 'vitest';
import { toolCallKeyFingerprint } from '../../src/api-key-fingerprint.js';
import { createLogger } from '../../src/logging.js';
import { VerifyaxTaskStore } from '../../src/tasks/store.js';
import { startEvaluateAgent } from '../../src/tools/evaluate-agent.js';
import { startGenerateScenario } from '../../src/tools/generate-scenario.js';
import type { ToolContext } from '../../src/tools/context.js';
import { payloadOf } from './helpers.js';

/** Public evaluation job payload: report fields, skill labels, rows, steps, summaries, errors. */
const servedEvaluationJob = {
  uuid: 'eval-1',
  simulation_uuid: 'run-1',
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

function sequentialStubContext(
  handlers: Array<(url: string, method: string) => { status?: number; body?: unknown } | null>
): ToolContext {
  let callIndex = 0;
  const client = new VerifyaxClient({
    apiKey: 'test',
    baseUrl: 'https://api.test/api/v1',
    webBaseUrl: 'https://api.test/web/api/v1',
    maxRetries: 0,
    fetch: async (url, init) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      const handler = handlers[callIndex];
      callIndex += 1;
      const response = handler?.(url, method);
      if (!response) {
        return new Response(JSON.stringify({ message: `no stub for call ${callIndex}` }), {
          status: 599,
          headers: { 'content-type': 'application/json' },
        });
      }
      const status = response.status ?? 200;
      const hasBody = response.body !== undefined;
      return new Response(hasBody ? JSON.stringify(response.body) : null, {
        status,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  return {
    client,
    logger: createLogger({ level: 'silent' }),
    apiKeyFingerprint: toolCallKeyFingerprint('test'),
  };
}

async function createGenerateTask(store: VerifyaxTaskStore, ctx: ToolContext) {
  const started = await startGenerateScenario(ctx, {
    name: 'demo',
    scenario_type: 'interview',
  });
  const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 1, {
    method: 'tools/call',
    params: { name: 'generate_scenario' },
  } as Request);
  store.setWork(task.taskId, {
    kind: 'generate_scenario',
    ctx,
    scenarioUuid: started.scenarioUuid,
    jobUuid: started.jobUuid,
    scenarioType: 'interview',
    isBatch: false,
  });
  return { taskId: task.taskId };
}

describe('MCP tasks', () => {
  it('refreshes generate_scenario from working to completed via getTask', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({
        body: { uuid: 's1', job_uuid: 'job-1' },
      }),
      () => ({
        body: { uuid: 'job-1', current_status: 'PROCESSING' },
      }),
      () => ({
        body: { uuid: 'job-1', current_status: 'COMPLETED' },
      }),
    ]);

    const { taskId } = await createGenerateTask(store, ctx);

    const working = await store.getTask(taskId);
    expect(working?.status).toBe('working');
    expect(working?.statusMessage).toContain('processing');

    const completed = await store.getTask(taskId);
    expect(completed?.status).toBe('completed');

    const result = payloadOf<{ success: boolean; scenario_uuid: string; job_status: string }>(
      await store.getTaskResult(taskId)
    );
    expect(result.success).toBe(true);
    expect(result.scenario_uuid).toBe('s1');
    expect(result.job_status).toBe('COMPLETED');
  });

  it('stores a structured tool error when generation fails', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({
        body: { uuid: 's2', job_uuid: 'job-2' },
      }),
      () => ({
        body: {
          uuid: 'job-2',
          current_status: 'FAILED',
          error_details: 'tags do not exist in the skill tags registry',
        },
      }),
    ]);

    const { taskId } = await createGenerateTask(store, ctx);
    const task = await store.getTask(taskId);
    expect(task?.status).toBe('completed');

    const result = await store.getTaskResult(taskId);
    const payload = payloadOf<{ success: boolean; reason: string }>(result);
    expect(result.isError).toBe(true);
    expect(payload.reason).toContain('skill tags registry');
  });

  it('cancels a generation job cooperatively', async () => {
    const store = new VerifyaxTaskStore();
    const cancel = vi.fn(async () => undefined);
    const ctx = sequentialStubContext([
      () => ({
        body: { uuid: 's3', job_uuid: 'job-3' },
      }),
    ]);
    ctx.client.jobs.cancel = cancel;

    const { taskId } = await createGenerateTask(store, ctx);
    await store.updateTaskStatus(taskId, 'cancelled', 'Client cancelled');
    expect(cancel).toHaveBeenCalledWith('job-3');
  });

  it('refreshes evaluate_agent through run and evaluation phases', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({ body: { newRunEstimatedCredits: 5 } }),
      () => ({ body: { simulation_uuid: 'run-1', evaluation_job_uuid: 'eval-1' } }),
      () => ({ body: { uuid: 'run-1', status: 'IN_PROGRESS' } }),
      () => ({ body: { uuid: 'run-1', status: 'COMPLETED' } }),
      () => ({ body: { uuid: 'eval-1', current_status: 'PROCESSING' } }),
      () => ({ body: { uuid: 'eval-1', current_status: 'COMPLETED' } }),
      () => ({ body: { uuid: 'run-1', status: 'COMPLETED' } }),
      () => ({ body: servedEvaluationJob }),
    ]);

    const started = await startEvaluateAgent(ctx, {
      agent_uuid: 'agent-1',
      scenario_uuid: 'scenario-1',
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 2, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: started.simulationUuid,
      creditsEstimate: started.creditsEstimate,
      phase: 'run',
      evalJobUuid: started.evalJobUuid,
    });

    expect((await store.getTask(task.taskId))?.status).toBe('working');
    expect((await store.getTask(task.taskId))?.status).toBe('working');
    const completed = await store.getTask(task.taskId);
    expect(completed?.status).toBe('completed');

    const payload = payloadOf<{
      success: boolean;
      simulation_uuid: string;
      evaluation: typeof servedEvaluationJob;
    }>(await store.getTaskResult(task.taskId));
    expect(payload.success).toBe(true);
    expect(payload.simulation_uuid).toBe('run-1');
    expect(payload.evaluation).toEqual(servedEvaluationJob);
    expect(payload.evaluation.evaluation.skills[0]?.grade_label).toBe('Proficient');
    expect(payload.evaluation.evaluation).not.toHaveProperty('overall_score');
  });

  it('surfaces a failed simulation run as a structured tool error', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({ body: { newRunEstimatedCredits: 5 } }),
      () => ({ body: { simulation_uuid: 'run-fail' } }),
      () => ({
        body: { uuid: 'run-fail', status: 'FAILED', error_details: 'agent unreachable' },
      }),
    ]);

    const started = await startEvaluateAgent(ctx, {
      agent_uuid: 'agent-1',
      scenario_uuid: 'scenario-1',
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 4, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: started.simulationUuid,
      creditsEstimate: started.creditsEstimate,
      phase: 'run',
    });

    const terminal = await store.getTask(task.taskId);
    expect(terminal?.status).toBe('completed');
    const result = await store.getTaskResult(task.taskId);
    expect(result.isError).toBe(true);
  });

  it('resolves evaluation job from evaluation_jobs[] when scalars are absent', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({ body: { newRunEstimatedCredits: 3 } }),
      () => ({ body: { simulation_uuid: 'run-3' } }),
      () => ({
        body: {
          uuid: 'run-3',
          status: 'COMPLETED',
          evaluation_jobs: [{ uuid: 'eval-0' }, { uuid: 'eval-3' }],
        },
      }),
      () => ({ body: { uuid: 'eval-3', current_status: 'COMPLETED' } }),
      () => ({ body: servedEvaluationJob }),
    ]);

    const started = await startEvaluateAgent(ctx, {
      agent_uuid: 'agent-1',
      scenario_uuid: 'scenario-1',
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 5, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: started.simulationUuid,
      creditsEstimate: started.creditsEstimate,
      phase: 'run',
    });

    const completed = await store.getTask(task.taskId);
    expect(completed?.status).toBe('completed');
    const payload = payloadOf<{ evaluation: typeof servedEvaluationJob }>(
      await store.getTaskResult(task.taskId)
    );
    expect(payload.evaluation).toEqual(servedEvaluationJob);
    expect(payload.evaluation.evaluation.skills[0]?.grade_label).toBe('Proficient');
  });

  it('returns batch fields when batch generation completes', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({
        body: {
          uuid: 's-batch',
          job_uuid: 'job-batch',
          batch_uuid: 'batch-1',
          batch_scenario_uuids: ['s-batch', 's-batch-2'],
        },
      }),
      () => ({ body: { uuid: 'job-batch', current_status: 'COMPLETED' } }),
    ]);

    const started = await startGenerateScenario(ctx, {
      name: 'batch',
      scenario_type: 'info_exchange',
      num_scenarios: 2,
      tag_pool: ['empathy'],
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 6, {
      method: 'tools/call',
      params: { name: 'generate_scenario' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'generate_scenario',
      ctx,
      scenarioUuid: started.scenarioUuid,
      jobUuid: started.jobUuid,
      scenarioType: 'info_exchange',
      isBatch: true,
      batchUuid: started.batchUuid,
      batchScenarioUuids: started.batchScenarioUuids,
    });

    await store.getTask(task.taskId);
    const payload = payloadOf<{
      batch_uuid: string;
      batch_scenario_uuids: string[];
    }>(await store.getTaskResult(task.taskId));
    expect(payload.batch_uuid).toBe('batch-1');
    expect(payload.batch_scenario_uuids).toEqual(['s-batch', 's-batch-2']);
  });

  it('polls evaluation through refreshEvalPhase when phase is already eval', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({ body: { uuid: 'eval-5', current_status: 'PROCESSING' } }),
      () => ({ body: { uuid: 'eval-5', current_status: 'COMPLETED' } }),
      () => ({ body: { uuid: 'run-5', status: 'COMPLETED' } }),
      () => ({ body: servedEvaluationJob }),
    ]);

    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 7, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: 'run-5',
      creditsEstimate: 1,
      phase: 'eval',
      evalJobUuid: 'eval-5',
    });

    expect((await store.getTask(task.taskId))?.status).toBe('working');
    expect((await store.getTask(task.taskId))?.status).toBe('completed');
  });

  it('surfaces a failed evaluation job', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({
        body: {
          uuid: 'eval-fail',
          current_status: 'FAILED',
          error_details: 'ground truth missing',
        },
      }),
      () => ({ body: { uuid: 'run-6', status: 'COMPLETED' } }),
    ]);

    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 8, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: 'run-6',
      creditsEstimate: null,
      phase: 'eval',
      evalJobUuid: 'eval-fail',
    });

    const terminal = await store.getTask(task.taskId);
    expect(terminal?.status).toBe('completed');
    const result = await store.getTaskResult(task.taskId);
    expect(result.isError).toBe(true);
  });

  it('triggers evaluation when the run completes without an eval job uuid', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({ body: { newRunEstimatedCredits: 2 } }),
      () => ({ body: { simulation_uuid: 'run-7' } }),
      () => ({ body: { uuid: 'run-7', status: 'COMPLETED' } }),
      () => ({ body: { evaluation_job_uuid: 'eval-7', job_uuid: 'eval-7' } }),
      () => ({ body: { uuid: 'eval-7', current_status: 'COMPLETED' } }),
      () => ({ body: servedEvaluationJob }),
    ]);

    const started = await startEvaluateAgent(ctx, {
      agent_uuid: 'agent-1',
      scenario_uuid: 'scenario-1',
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 9, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: started.simulationUuid,
      creditsEstimate: started.creditsEstimate,
      phase: 'run',
    });

    expect((await store.getTask(task.taskId))?.status).toBe('completed');
  });

  it('fails when evaluation cannot be triggered after a completed run', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({ body: { newRunEstimatedCredits: 2 } }),
      () => ({ body: { simulation_uuid: 'run-8' } }),
      () => ({ body: { uuid: 'run-8', status: 'COMPLETED' } }),
      () => null,
    ]);

    const started = await startEvaluateAgent(ctx, {
      agent_uuid: 'agent-1',
      scenario_uuid: 'scenario-1',
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 10, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: started.simulationUuid,
      creditsEstimate: started.creditsEstimate,
      phase: 'run',
    });

    const terminal = await store.getTask(task.taskId);
    expect(terminal?.status).toBe('completed');
    const result = await store.getTaskResult(task.taskId);
    expect(result.isError).toBe(true);
  });

  it('marks the task failed when eval phase lacks a job uuid', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([]);
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 11, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: 'run-9',
      creditsEstimate: null,
      phase: 'eval',
    });

    const terminal = await store.getTask(task.taskId);
    expect(terminal?.status).toBe('failed');
  });

  it('logs and continues when VerifyAX cancel fails', async () => {
    const store = new VerifyaxTaskStore();
    const ctx = sequentialStubContext([
      () => ({ body: { uuid: 's-cancel', job_uuid: 'job-cancel' } }),
    ]);
    ctx.client.jobs.cancel = vi.fn(async () => {
      throw new Error('cancel rejected');
    });

    const { taskId } = await createGenerateTask(store, ctx);
    await expect(
      store.updateTaskStatus(taskId, 'cancelled', 'Client cancelled')
    ).resolves.toBeUndefined();
    expect(ctx.client.jobs.cancel).toHaveBeenCalledWith('job-cancel');
  });

  it('passes through getTask when no VerifyAX work is registered', async () => {
    const store = new VerifyaxTaskStore();
    const task = await store.createTask({ ttl: 60_000 }, 99, {
      method: 'tools/call',
      params: {},
    } as Request);
    const fetched = await store.getTask(task.taskId);
    expect(fetched?.taskId).toBe(task.taskId);
    expect(fetched?.status).toBe('working');
    store.cleanup();
  });

  it('cancels an evaluation simulation cooperatively', async () => {
    const store = new VerifyaxTaskStore();
    const cancel = vi.fn(async () => undefined);
    const ctx = sequentialStubContext([
      () => ({ body: { newRunEstimatedCredits: 5 } }),
      () => ({ body: { simulation_uuid: 'run-2' } }),
    ]);
    ctx.client.simulations.cancel = cancel;

    const started = await startEvaluateAgent(ctx, {
      agent_uuid: 'agent-1',
      scenario_uuid: 'scenario-1',
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 3, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: started.simulationUuid,
      creditsEstimate: started.creditsEstimate,
      phase: 'run',
    });

    await store.updateTaskStatus(task.taskId, 'cancelled', 'Client cancelled');
    expect(cancel).toHaveBeenCalledWith('run-2');
  });

  it('cancels an evaluation job cooperatively when in eval phase', async () => {
    const store = new VerifyaxTaskStore();
    const simCancel = vi.fn(async () => undefined);
    const jobCancel = vi.fn(async () => undefined);
    const ctx = sequentialStubContext([
      () => ({ body: { newRunEstimatedCredits: 5 } }),
      () => ({ body: { simulation_uuid: 'run-3' } }),
    ]);
    ctx.client.simulations.cancel = simCancel;
    ctx.client.jobs.cancel = jobCancel;

    const started = await startEvaluateAgent(ctx, {
      agent_uuid: 'agent-1',
      scenario_uuid: 'scenario-1',
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 4, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: started.simulationUuid,
      creditsEstimate: started.creditsEstimate,
      phase: 'eval',
      evalJobUuid: 'eval-job-1',
    });

    await store.updateTaskStatus(task.taskId, 'cancelled', 'Client cancelled');
    expect(jobCancel).toHaveBeenCalledWith('eval-job-1');
    expect(simCancel).not.toHaveBeenCalled();
  });

  it('does not overwrite a cancelled task when an in-flight refresh completes', async () => {
    const store = new VerifyaxTaskStore();
    let releaseJobGet!: () => void;
    const blockedJobGet = new Promise<void>((resolve) => {
      releaseJobGet = resolve;
    });
    let jobGets = 0;

    const client = new VerifyaxClient({
      apiKey: 'test',
      baseUrl: 'https://api.test/api/v1',
      webBaseUrl: 'https://api.test/web/api/v1',
      maxRetries: 0,
      fetch: async (url, init) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET' && url.includes('/jobs/job-race')) {
          jobGets += 1;
          if (jobGets === 1) {
            await blockedJobGet;
          }
          return new Response(JSON.stringify({ uuid: 'job-race', current_status: 'COMPLETED' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (method === 'POST' && url.includes('/scenarios/generate')) {
          return new Response(JSON.stringify({ uuid: 's-race', job_uuid: 'job-race' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ message: 'unexpected' }), { status: 599 });
      },
    });
    const ctx: ToolContext = {
      client,
      logger: createLogger({ level: 'silent' }),
      apiKeyFingerprint: toolCallKeyFingerprint('test'),
    };

    const { taskId } = await createGenerateTask(store, ctx);
    const refresh = store.getTask(taskId);
    await vi.waitFor(() => {
      expect(jobGets).toBe(1);
    });

    const cancel = store.updateTaskStatus(taskId, 'cancelled', 'Client cancelled');
    releaseJobGet();
    await refresh;
    await cancel;

    const task = await store.getTask(taskId);
    expect(task?.status).toBe('cancelled');
    expect(task?.statusMessage).toBe('Client cancelled');
  });

  it('does not log a failed audit when cancel loses a race to completion', async () => {
    const lines: string[] = [];
    const store = new VerifyaxTaskStore();
    let releaseJobGet!: () => void;
    const blockedJobGet = new Promise<void>((resolve) => {
      releaseJobGet = resolve;
    });
    let jobGets = 0;

    const client = new VerifyaxClient({
      apiKey: 'test',
      baseUrl: 'https://api.test/api/v1',
      webBaseUrl: 'https://api.test/web/api/v1',
      maxRetries: 0,
      fetch: async (url, init) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET' && url.includes('/jobs/job-audit-race')) {
          jobGets += 1;
          if (jobGets === 1) {
            await blockedJobGet;
          }
          return new Response(
            JSON.stringify({ uuid: 'job-audit-race', current_status: 'COMPLETED' }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          );
        }
        if (method === 'POST' && url.includes('/scenarios/generate')) {
          return new Response(
            JSON.stringify({ uuid: 's-audit-race', job_uuid: 'job-audit-race' }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          );
        }
        return new Response(JSON.stringify({ message: 'unexpected' }), { status: 599 });
      },
    });
    const ctx: ToolContext = {
      client,
      logger: createLogger({ level: 'info', write: (line) => lines.push(line) }),
      apiKeyFingerprint: toolCallKeyFingerprint('test'),
    };
    ctx.client.jobs.cancel = async () => undefined;

    const { taskId } = await createGenerateTask(store, ctx);
    const refresh = store.getTask(taskId);
    await vi.waitFor(() => {
      expect(jobGets).toBe(1);
    });

    releaseJobGet();
    await refresh;
    await expect(store.updateTaskStatus(taskId, 'cancelled', 'Client cancelled')).rejects.toThrow(
      /terminal status/
    );

    const task = await store.getTask(taskId);
    expect(task?.status).toBe('completed');

    const audits = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.msg === 'tool call');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.success).toBe(true);
  });

  it('serializes concurrent getTask refreshes so the run is fetched once', async () => {
    const store = new VerifyaxTaskStore();
    let releaseRunGet!: () => void;
    const blockedRunGet = new Promise<void>((resolve) => {
      releaseRunGet = resolve;
    });
    let runGets = 0;

    const client = new VerifyaxClient({
      apiKey: 'test',
      baseUrl: 'https://api.test/api/v1',
      webBaseUrl: 'https://api.test/web/api/v1',
      maxRetries: 0,
      fetch: async (url, init) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET' && url.includes('/simulations/run-race')) {
          runGets += 1;
          if (runGets === 1) {
            await blockedRunGet;
          }
          return new Response(
            JSON.stringify({
              uuid: 'run-race',
              status: 'COMPLETED',
              evaluation_job_uuid: 'eval-once',
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          );
        }
        if (method === 'GET' && url.includes('/jobs/eval-once')) {
          return new Response(JSON.stringify({ uuid: 'eval-once', current_status: 'COMPLETED' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (method === 'GET' && url.includes('/simulations/evaluations/eval-once')) {
          return new Response(JSON.stringify(servedEvaluationJob), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (method === 'POST' && url.includes('/engine/workspace-credit-preview')) {
          return new Response(JSON.stringify({ newRunEstimatedCredits: 1 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (method === 'POST' && url.includes('/engine/simulate/scenario')) {
          return new Response(JSON.stringify({ simulation_uuid: 'run-race' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ message: 'unexpected' }), { status: 599 });
      },
    });
    const ctx: ToolContext = {
      client,
      logger: createLogger({ level: 'silent' }),
      apiKeyFingerprint: toolCallKeyFingerprint('test'),
    };

    const started = await startEvaluateAgent(ctx, {
      agent_uuid: 'agent-1',
      scenario_uuid: 'scenario-1',
    });
    const task = await store.createTask({ ttl: 3_600_000, pollInterval: 100 }, 12, {
      method: 'tools/call',
      params: { name: 'evaluate_agent' },
    } as Request);
    store.setWork(task.taskId, {
      kind: 'evaluate_agent',
      ctx,
      simulationUuid: started.simulationUuid,
      creditsEstimate: started.creditsEstimate,
      phase: 'run',
    });

    const first = store.getTask(task.taskId);
    await vi.waitFor(() => {
      expect(runGets).toBe(1);
    });
    const second = store.getTask(task.taskId);
    releaseRunGet();
    await Promise.all([first, second]);

    // runExclusive serializes the concurrent refreshes: the blocked first refresh holds the
    // lock, so the second getTask does not kick off a second run fetch.
    expect(runGets).toBe(1);
  });

  describe('tool-call audit logging', () => {
    function toolCallEntries(lines: string[]): Record<string, unknown>[] {
      return lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.msg === 'tool call');
    }

    it('logs one info line when generation completes and not on a second poll', async () => {
      const lines: string[] = [];
      const store = new VerifyaxTaskStore();
      const ctx = sequentialStubContext([
        () => ({ body: { uuid: 's-log', job_uuid: 'job-log' } }),
        () => ({ body: { uuid: 'job-log', current_status: 'COMPLETED' } }),
      ]);
      ctx.logger = createLogger({ level: 'info', write: (line) => lines.push(line) });

      const { taskId } = await createGenerateTask(store, ctx);
      await store.getTask(taskId);
      expect(toolCallEntries(lines)).toHaveLength(1);
      expect(toolCallEntries(lines)[0]?.tool).toBe('generate_scenario');
      expect(toolCallEntries(lines)[0]?.success).toBe(true);

      await store.getTask(taskId);
      expect(toolCallEntries(lines)).toHaveLength(1);
    });

    it('logs info with success false when generation fails, keeping the error log', async () => {
      const lines: string[] = [];
      const store = new VerifyaxTaskStore();
      const ctx = sequentialStubContext([
        () => ({ body: { uuid: 's-fail', job_uuid: 'job-fail' } }),
        () => ({
          body: {
            uuid: 'job-fail',
            current_status: 'FAILED',
            error_details: 'boom',
          },
        }),
      ]);
      ctx.logger = createLogger({ level: 'info', write: (line) => lines.push(line) });

      const { taskId } = await createGenerateTask(store, ctx);
      await store.getTask(taskId);

      const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(
        parsed.some((entry) => entry.level === 'error' && entry.msg === 'generate_scenario failed')
      ).toBe(true);
      const audits = toolCallEntries(lines);
      expect(audits).toHaveLength(1);
      expect(audits[0]?.success).toBe(false);
    });

    it('logs a thrown status fetch as a failed tool call and rethrows', async () => {
      const lines: string[] = [];
      const store = new VerifyaxTaskStore();
      const ctx = sequentialStubContext([
        () => ({ body: { uuid: 's-throw', job_uuid: 'job-throw' } }),
        () => ({ status: 500, body: { message: 'upstream down' } }),
        () => ({ body: { uuid: 'job-throw', current_status: 'PROCESSING' } }),
      ]);
      ctx.logger = createLogger({ level: 'info', write: (line) => lines.push(line) });

      const { taskId } = await createGenerateTask(store, ctx);
      await expect(store.getTask(taskId)).rejects.toThrow();

      const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(
        parsed.some((entry) => entry.level === 'error' && entry.msg === 'generate_scenario failed')
      ).toBe(true);
      const audits = toolCallEntries(lines);
      expect(audits).toHaveLength(1);
      expect(audits[0]?.success).toBe(false);
      expect(audits[0]?.tool).toBe('generate_scenario');
      expect(typeof audits[0]?.key_fingerprint).toBe('string');
      expect(typeof audits[0]?.duration_ms).toBe('number');

      // The task stays non-terminal, so a later poll can still observe progress.
      const task = await store.getTask(taskId);
      expect(task?.status).toBe('working');
      expect(toolCallEntries(lines)).toHaveLength(1);
    });

    it('logs only once when cancel is queued and an in-flight refresh throws', async () => {
      const lines: string[] = [];
      const store = new VerifyaxTaskStore();
      let releaseJobGet!: () => void;
      const blockedJobGet = new Promise<void>((resolve) => {
        releaseJobGet = resolve;
      });
      let jobGets = 0;

      const client = new VerifyaxClient({
        apiKey: 'test',
        baseUrl: 'https://api.test/api/v1',
        webBaseUrl: 'https://api.test/web/api/v1',
        maxRetries: 0,
        fetch: async (url, init) => {
          const method = (init?.method ?? 'GET').toUpperCase();
          if (method === 'GET' && url.includes('/jobs/job-cancel-throw')) {
            jobGets += 1;
            if (jobGets === 1) {
              await blockedJobGet;
            }
            return new Response(JSON.stringify({ message: 'upstream down' }), {
              status: 500,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (method === 'POST' && url.includes('/scenarios/generate')) {
            return new Response(
              JSON.stringify({ uuid: 's-cancel-throw', job_uuid: 'job-cancel-throw' }),
              {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }
            );
          }
          return new Response(JSON.stringify({ message: 'unexpected' }), { status: 599 });
        },
      });
      const ctx: ToolContext = {
        client,
        logger: createLogger({ level: 'info', write: (line) => lines.push(line) }),
        apiKeyFingerprint: toolCallKeyFingerprint('test'),
      };
      ctx.client.jobs.cancel = async () => undefined;

      const { taskId } = await createGenerateTask(store, ctx);
      const refresh = store.getTask(taskId);
      await vi.waitFor(() => {
        expect(jobGets).toBe(1);
      });

      const cancel = store.updateTaskStatus(taskId, 'cancelled', 'Client cancelled');
      releaseJobGet();
      await expect(refresh).rejects.toThrow();
      await cancel;

      const task = await store.getTask(taskId);
      expect(task?.status).toBe('cancelled');

      const audits = toolCallEntries(lines);
      expect(audits).toHaveLength(1);
      expect(audits[0]?.tool).toBe('generate_scenario');
      expect(audits[0]?.success).toBe(false);
    });

    it('logs a client cancellation once', async () => {
      const lines: string[] = [];
      const store = new VerifyaxTaskStore();
      const ctx = sequentialStubContext([
        () => ({ body: { uuid: 's-cancel-log', job_uuid: 'job-cancel-log' } }),
      ]);
      ctx.client.jobs.cancel = async () => undefined;
      ctx.logger = createLogger({ level: 'info', write: (line) => lines.push(line) });

      const { taskId } = await createGenerateTask(store, ctx);
      await store.updateTaskStatus(taskId, 'cancelled', 'Client cancelled');

      const audits = toolCallEntries(lines);
      expect(audits).toHaveLength(1);
      expect(audits[0]?.tool).toBe('generate_scenario');
      expect(audits[0]?.success).toBe(false);
      expect(typeof audits[0]?.key_fingerprint).toBe('string');
      expect(typeof audits[0]?.duration_ms).toBe('number');

      await store.getTask(taskId);
      await expect(store.updateTaskStatus(taskId, 'cancelled', 'Client cancelled')).rejects.toThrow(
        /terminal status/
      );
      expect(toolCallEntries(lines)).toHaveLength(1);
    });
  });
});
