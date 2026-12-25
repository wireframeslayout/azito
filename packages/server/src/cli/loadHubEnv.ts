import { readEnvValue, resolveServerEnvPath } from '../shared/envFile';
import { isReleaseMode } from '../shared/releaseInfo';

/** The settings that say which data the hub works on. */
const DATA_KEYS = ['AZITO_DATA_DIR', 'AZITO_MASTER_KEY', 'AZITO_SIDEKICKS_DIR'];

/**
 * A command run from a shell does not get the hub's `.env`, and `azito db` / `azito rollback` have to act on the hub's data,
 * not on the default folder. Who wins is as for the hub: in a release `run.sh` / `run.ps1` load the file over the
 * environment; from source (`--env-file`) the environment wins.
 */
export function loadHubDataEnv(envFile: string = resolveServerEnvPath(), env: NodeJS.ProcessEnv = process.env, release: boolean = isReleaseMode()): void {
  for (const key of DATA_KEYS) {
    const value = readEnvValue(envFile, key);
    if (value && (release || !env[key])) env[key] = value;
  }
}
