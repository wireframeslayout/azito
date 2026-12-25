import { readEnvValue, resolveServerEnvPath } from '../shared/envFile';

/** The settings that say which data the hub works on. */
const DATA_KEYS = ['AZITO_DATA_DIR', 'AZITO_MASTER_KEY', 'AZITO_SIDEKICKS_DIR'];

/**
 * A command run from a shell does not get the hub's `.env`, and `azito db` / `azito rollback` have to act on the hub's data,
 * not on the default folder. The environment wins over the file, as for the hub itself.
 */
export function loadHubDataEnv(envFile: string = resolveServerEnvPath(), env: NodeJS.ProcessEnv = process.env): void {
  for (const key of DATA_KEYS) {
    if (env[key]) continue;
    const value = readEnvValue(envFile, key);
    if (value) env[key] = value;
  }
}
