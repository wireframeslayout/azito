import fs from 'fs';
import path from 'path';
import { runnerCommand } from '../modules/sessions/host/runnerEntry';

/**
 * The command that starts a runner on an agent server. The bundle has `azito-runner.cjs` beside the agent; the folder is
 * resolved now, so that a runner is not started through the `current` link an update moves.
 */
export function agentRunnerCommand(entry: string): string[] {
  const bundled = path.basename(entry).endsWith('.cjs');
  return runnerCommand(bundled ? path.dirname(fs.realpathSync(entry)) : null);
}
