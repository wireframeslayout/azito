import { ISOLATION_MASKED_ENV } from '../../shared/auth/isolationMaskedEnv';

/**
 * What the conversation of a workflow step is started with, wherever it runs (its runner or a window): no key of the hub,
 * and a push script that commits no untracked file by itself.
 */
export const STEP_ENV: Readonly<Record<string, string>> = Object.freeze({
  ...ISOLATION_MASKED_ENV,
  AZITO_COMMIT_TRACKED_ONLY: '1',
});
