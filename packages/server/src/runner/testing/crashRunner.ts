// A runner that ends itself (SIGKILL) at the step named in `crash-runner` of the fixture, once.
import fs from 'fs';
import path from 'path';
import { HARNESS_DRIVERS } from '../harness/harnessDrivers';
import { runSession, type RunnerSteps } from '../runSession';

const specFile = process.argv[2];
// The fixture's folder is above the spec file: <fixture>/data/sessions/... for the hub's machine, deeper for an agent server.
function findMarker(): string {
  let folder = path.dirname(specFile);
  while (folder !== path.dirname(folder) && !fs.existsSync(path.join(folder, 'crash-runner'))) folder = path.dirname(folder);
  return path.join(folder, 'crash-runner');
}

function at(step: keyof RunnerSteps): () => void {
  return () => {
    const marker = findMarker();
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

void runSession(specFile, HARNESS_DRIVERS, steps).then(() => process.exit(0));
