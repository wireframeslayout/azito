// Entry of the session runner (bundled as azito-runner.cjs). `node azito-runner.cjs <spec file>`.
import fs from 'fs';
import path from 'path';
import { RUNNER_FILES } from '../shared/sessionRunner/sessionFiles';
import { HARNESS_DRIVERS } from './harness/harnessDrivers';
import { runSession } from './runSession';

const specFile = process.argv[2];
if (!specFile) {
  console.error('usage: azito-runner <spec file>');
  process.exit(2);
}

/** The runner has no terminal: what goes wrong is written beside its files. */
function fail(err: unknown): void {
  const text = err instanceof Error ? err.stack ?? err.message : String(err);
  fs.appendFileSync(path.join(path.dirname(specFile), RUNNER_FILES.log), `${new Date().toISOString()} ${text}\n`, { mode: 0o600 });
  process.exit(1);
}

process.on('uncaughtException', fail);
// The hub that started it going away (a closed pipe, a hang-up) is not the runner's end.
process.on('SIGHUP', () => undefined);
runSession(specFile, HARNESS_DRIVERS).then(() => process.exit(0), fail);
