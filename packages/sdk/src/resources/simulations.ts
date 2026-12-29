import type { VerifyaxClient } from '../client.js';
import { JobFailedError, VerifyaxError } from '../errors.js';
import { type PollOptions, pollUntilTerminal } from '../polling.js';
import type {
  CreditPreview,
  CreditPreviewRequest,
  Evaluation,
  ListRunsParams,
  RunOutput,
  SimulateRequest,
  SimulateResponse,
  SimulationEvaluationEnvelope,
  SimulationRun,
} from '../types.js';

/** Simulation runs and evaluation. */
export class SimulationsResource {
  constructor(private readonly client: VerifyaxClient) {}

  /** Estimate credits for a run before triggering it. */
  async creditPreview(body: CreditPreviewRequest): Promise<CreditPreview> {
    return this.client.request<CreditPreview>('POST', '/engine/workspace-credit-preview', { body });
  }

  /** Trigger a simulation run of an agent against a scenario. */
  async simulate(body: SimulateRequest): Promise<SimulateResponse> {
    return this.client.request<SimulateResponse>('POST', '/engine/simulate/scenario', { body });
  }

  async get(simulationUuid: string): Promise<SimulationRun> {
    return this.client.request<SimulationRun>('GET', `/simulations/${simulationUuid}`);
  }

  async list(params: ListRunsParams = {}): Promise<SimulationRun[]> {
    const response = await this.client.request<SimulationRun[] | { items: SimulationRun[] }>(
      'GET',
      '/simulations',
      { query: params }
    );
    if (Array.isArray(response)) {
      return response;
    }
    return response?.items ?? [];
  }

  /** Runs for a single scenario. */
  async listForScenario(scenarioUuid: string): Promise<SimulationRun[]> {
    return this.client.request<SimulationRun[]>('GET', `/simulations/scenarios/${scenarioUuid}`);
  }

  async cancel(simulationUuid: string): Promise<void> {
    await this.client.request<void>('POST', `/simulations/${simulationUuid}/cancel`);
  }

  /** Delete a run. Terminal runs only. */
  async delete(simulationUuid: string): Promise<void> {
    await this.client.request<void>('DELETE', `/simulations/${simulationUuid}`);
  }

  // `triggerEvaluation()` (POST /engine/evaluate/trigger) was removed: the endpoint no longer
  // exists in the live API (confirmed 2026-12-11). Start runs with `evaluate_on_complete: true`
  // and read `evaluation_job_uuid` off the run / simulate response instead.

  /** Fetch evaluation results by the run's `evaluation_job_uuid`. */
  async getEvaluation(evaluationJobUuid: string): Promise<Evaluation> {
    return this.client.request<Evaluation>('GET', `/simulations/evaluations/${evaluationJobUuid}`);
  }

  /** Gateway reporting shortcut — the evaluation payload for a run. */
  async getEvaluationReport(simulationUuid: string): Promise<Evaluation> {
    const envelope = await this.client.request<SimulationEvaluationEnvelope>(
      'GET',
      `/simulations/${simulationUuid}/evaluation`
    );
    if (envelope.success && envelope.data !== undefined) {
      return envelope.data;
    }
    throw new VerifyaxError(
      envelope.success
        ? `Evaluation report for run ${simulationUuid} did not include a payload`
        : `Evaluation report for run ${simulationUuid} is not available yet`,
      { responseBody: envelope }
    );
  }

  // The `/simulations/{id}/evaluation/scores` and batch `/simulations/scores`
  // shortcut endpoints were removed from the canonical spec (they declared a
  // `{ success, data }` envelope the live API never returned — see upstream
  // issue #3095). Scores are available via getEvaluationReport()/getEvaluation()
  // on the evaluation payload, so the standalone getEvaluationScores()/getScores()
  // helpers were dropped.

  /**
   * Served run output for a completed run: outcome, timing, and the conversation
   * in `history.entries`. Each entry has `index`, `transcript_index`, `timestamp`,
   * `kind`, and `transcript_entry` (`timestamp`, `from_agent`, `to_agent`,
   * `content`, `files`). The published OpenAPI spec still types the body as a
   * free-form object.
   */
  async getOutput(simulationUuid: string): Promise<RunOutput> {
    return this.client.request<RunOutput>('GET', `/simulations/${simulationUuid}/output`);
  }

  /**
   * Download a binary run artifact (transcripts, evidence, evaluation outputs).
   * `path` is relative to the run directory and must start with `files/`.
   * Returns the raw bytes — write them to disk; don't JSON-parse.
   */
  async downloadFile(simulationUuid: string, path: string): Promise<Uint8Array> {
    return this.client.request<Uint8Array>('GET', `/simulations/${simulationUuid}/files`, {
      query: { path },
      responseType: 'arrayBuffer',
    });
  }

  /** Poll a run until it reaches COMPLETED, throwing on FAILED/CANCELLED. */
  async waitForRun(simulationUuid: string, options: PollOptions = {}): Promise<SimulationRun> {
    return pollUntilTerminal<SimulationRun>({
      ...options,
      fetchOnce: () => this.get(simulationUuid),
      isSuccess: (run) => run.status === 'COMPLETED',
      isFailure: (run) => run.status === 'FAILED' || run.status === 'CANCELLED',
      onFailure: (run) => {
        throw new JobFailedError(`Run ${simulationUuid} ended in ${run.status}`, {
          jobUuid: simulationUuid,
          jobStatus: run.status,
        });
      },
      describeTimeout: (timeoutMs) =>
        `Run ${simulationUuid} did not complete within ${String(timeoutMs)}ms`,
    });
  }
}
