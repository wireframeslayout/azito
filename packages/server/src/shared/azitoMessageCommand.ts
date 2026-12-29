import * as path from 'node:path';
import { resolveRoot } from './releaseInfo';

/** The `azito-message.mjs` the hub itself carries (the bundle's copy or the checkout's), as for the local `azitoctl`. */
export function localAzitoMessageScript(): string {
  return path.join(resolveRoot(), 'harness', 'bin', 'azito-message.mjs');
}

/**
 * The command a terminal notice tells Claude Code to run, ready to paste into a shell: `"<node>" "<script>" read <id>`.
 * `node` is the hub's own (a terminal notice goes to the hub's machine only): the pane's PATH may have none.
 * Null when the script location is unknown or a path cannot be safely put in double quotes (the notice then names `/azt-message`).
 */
export function azitoMessageReadCommand(nodePath: string, scriptPath: string | null, messageId: string): string | null {
  if (scriptPath === null || scriptPath === '') return null;
  if ([nodePath, scriptPath].some((file) => /["$`\\\r\n]/.test(file))) return null;
  return `"${nodePath}" "${scriptPath}" read ${messageId}`;
}
