import type { VerifyaxClient } from '@verifyax/sdk';
import type { Logger } from '../logging.js';

/** Shared dependencies passed to every tool handler. */
export interface ToolContext {
  client: VerifyaxClient;
  logger: Logger;
  /** Stable fingerprint of the VerifyAX API key (never the key itself). */
  apiKeyFingerprint: string;
}
