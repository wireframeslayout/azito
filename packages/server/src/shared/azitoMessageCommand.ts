import * as path from 'node:path';
import { resolveRoot } from './releaseInfo';

/** The `azito-message.mjs` the hub itself carries (the bundle's copy or the checkout's), as for the local `azitoctl`. */
export function localAzitoMessageScript(): string {
  return path.join(resolveRoot(), 'harness', 'bin', 'azito-message.mjs');
}

/**
 * The command a terminal notice tells Claude Code to run, ready to paste into a shell: `node "<script>" read <id>`.
 * Null when the script location is unknown or cannot be safely put in double quotes (the notice then names `/azt-message`).
 */
export function azitoMessageReadCommand(scriptPath: string | null, messageId: string): string | null {
  if (scriptPath === null || scriptPath === '') return null;
  if (/["$`\\\r\n]/.test(scriptPath)) return null;
  return `node "${scriptPath}" read ${messageId}`;
}
