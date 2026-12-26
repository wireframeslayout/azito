import { harnessLocation, homeDirOf, readTextIfPresent } from '../servers/agent-deploy/harnessLocation';
import type { IFileOps } from '../../shared/fs/fileOps';
import { pathApiFor } from '../../shared/os/hostPath';
import { SessionError } from './Session';

/**
 * The hooks installed on a host must know headless conversations (`AZITO_HEADLESS_SESSION`): older ones report them as work
 * in a pane, and their questions as a pane's. A host with no hooks has nothing to report.
 */
export async function assertHarnessKnowsConversations(files: IFileOps, prefix: string, serverName: string): Promise<void> {
  const { harnessDir } = harnessLocation(files.platform, await homeDirOf(files), prefix);
  // A Windows host runs the Node hook; any other the shell ones, which are updated together.
  const name = files.platform === 'win32' ? 'azito-hook.mjs' : 'azito-activity.sh';
  const hook = await readTextIfPresent(files, pathApiFor(files.platform).join(harnessDir, 'hooks', name));
  if (hook === null || hook.includes('AZITO_HEADLESS_SESSION')) return;
  throw new SessionError(409, 'harness_outdated', `The harness on ${serverName} is older than chat conversations: update it in the server's settings`);
}
