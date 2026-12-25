// A runner that ends itself (SIGKILL) at the step named in `crash-runner` of the fixture, once.
import fs from 'fs';
import path from 'path';
import { runSession, type RunnerSteps } from '../runSession';

const specFile = process.argv[2];
// <fixture>/data/sessions/g2-<session>/<generation>/spec-<n>.json
const marker = path.resolve(path.dirname(specFile), '../../../../crash-runner');

function at(step: keyof RunnerSteps): () => void {
  return () => {
    if (!fs.existsSync(marker) || fs.readFileSync(marker, 'utf8') !== step) return;
    fs.rmSync(marker);
    process.kill(process.pid, 'SIGKILL');
  };
}

const steps: RunnerSteps = {
  spawned: at('spawned'),
  beforeAccept: at('beforeAccept'),
  accepted: at('accepted'),
  written: at('written'),
  delivered: at('delivered'),
  beforeReceipt: at('beforeReceipt'),
};

void runSession(specFile, steps).then(() => process.exit(0));
