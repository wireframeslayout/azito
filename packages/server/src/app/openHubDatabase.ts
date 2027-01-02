import fs from 'fs';
import path from 'path';
import type { DataPaths, LegacyPaths } from '../shared/dataDir';
import { openHubData, type HubData } from '../shared/db/generation/openHubData';
import type { HostEnv } from '../shared/os/hostEnv';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';
import { getBundleRoot, getReleaseInfo, resolveRoot } from '../shared/releaseInfo';
import { resolveUiToken } from '../shared/uiToken';
import { misaoWindowsTaskExists } from '../modules/system/misao/misaoLocalWindows';
import { hasMisaoToRelyOn, resolveInstallPrefix } from '../modules/system/misao/misaoPaths';
import { createMisaoServiceManager } from '../modules/system/createServiceManager';
import { runCommand } from '../modules/system/serviceManager';
import { UpdateStateManager } from '../modules/system/UpdateStateManager';
import { serveGenerationChoice } from './choiceServer';
import { startHubExitWithParent } from './hubExitWithParent';

/** How long to wait for a hub that is still closing (a restart) before saying that another one is running. */
const DATABASE_WAIT_MS = 10_000;

export interface HubDatabaseInput {
  paths: DataPaths;
  legacy: LegacyPaths;
  hostEnv: HostEnv;
  secretFileGuard: SecretFileGuard;
  listen: { host: string; port: number };
  /** The process a task-launched Windows hub follows. */
  exitWithPid: number | undefined;
}

/**
 * A release install runs its panes on the bundled misao, so a new installation's local server starts on misao, but only
 * when there is a misao to rely on (the managed service is defined, or MISAO_SOCKET is set; install.sh / install.ps1 set
 * both up). Otherwise, and for a source checkout (`npm run dev`), it starts on tmux.
 */
async function freshLocalMux(hostEnv: HostEnv): Promise<'misao' | 'tmux'> {
  if (getReleaseInfo() === null) return 'tmux';
  // The Task Scheduler is asked only when nothing cheaper answers, and a failed question counts as "no misao to rely on":
  // it is not a dependency of starting the hub, and this only picks the default of a database that does not exist yet.
  let windowsTaskDefined = false;
  if (hostEnv.platform === 'win32' && !process.env.MISAO_SOCKET) {
    try {
      windowsTaskDefined = await misaoWindowsTaskExists(hostEnv);
    } catch (err) {
      console.warn(`[azito] Could not ask the Task Scheduler whether the misao task exists, so a new database starts on tmux: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // systemd / launchd: a misao service registered by another install is not one to rely on.
  const service = createMisaoServiceManager(hostEnv, runCommand, resolveInstallPrefix(getBundleRoot()));
  const ownUnit = 'manager' in service && service.manager.ownership?.().kind === 'same';
  return hasMisaoToRelyOn(process.env, windowsTaskDefined || ownUnit) ? 'misao' : 'tmux';
}

/** The updater removes the new version's folder and only says "timed out": the reason has to be in the update log. */
function logToRunningUpdate(input: HubDatabaseInput, message: string): void {
  const states = new UpdateStateManager(input.paths.updateState, input.paths.updateLog, input.secretFileGuard);
  const state = states.read();
  if (state?.status !== 'running' || state.toVersion !== getReleaseInfo()?.version) return;
  states.appendLog(`${state.toVersion} could not open the database: ${message}`);
  states.appendLog('The previous version runs again with its database unchanged. See "Database generations" in docs/*/install-and-update.md');
}

/** The one entry of the hub to its database. When the operator has to choose between two, only that question is served meanwhile. */
export async function openHubDatabase(input: HubDatabaseInput): Promise<HubData> {
  const { paths, hostEnv, secretFileGuard } = input;
  try {
    return await openHubData({
      paths,
      legacy: input.legacy,
      secretFileGuard,
      waitMs: DATABASE_WAIT_MS,
      freshLocalDefaultMux: await freshLocalMux(hostEnv),
      onStep: (step) => console.log(`[db] generation build: ${step}`),
      choose: async (sides) => {
        const follow = startHubExitWithParent({ hostEnv, pid: input.exitWithPid, onGone: () => process.exit(0), warn: console.warn, info: console.log });
        try {
          return await serveGenerationChoice({
            ...input.listen,
            sides,
            uiToken: resolveUiToken(paths.uiToken, secretFileGuard),
            version: getReleaseInfo()?.version ?? 'dev',
            publicDir: path.join(resolveRoot(), 'public'),
          });
        } finally {
          follow?.stop();
        }
      },
    });
  } catch (err) {
    logToRunningUpdate(input, (err as Error).message);
    throw err;
  }
}
