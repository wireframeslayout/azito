// The hub's part, in a process of its own: sends one message and is killed (SIGKILL) at the named step.
// usage: hubRole.ts <fixture json> <session id> <message id> <text> <step>
import { createSessions } from '../createSessions';
import { RunnerLink } from '../host/RunnerLink';
import { SqliteTurnRepository } from '../SqliteTurnRepository';
import { openDb, sessionsDeps, type Fixture } from './sessionHarness';

const [fixtureJson, sessionId, id, text, step] = process.argv.slice(2);
const die = (): never => {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
};

function wrap<T extends object, K extends keyof T>(target: T, name: K, before: string | null, after: string | null): void {
  const original = target[name] as (this: T, ...args: unknown[]) => unknown;
  target[name] = function (this: T, ...args: unknown[]) {
    if (step === before) die();
    const result = original.apply(this, args);
    if (step === after) die();
    return result;
  } as T[K];
}

wrap(SqliteTurnRepository.prototype, 'record', 'beforeRecord', 'afterRecord');
// Marked as sent, nothing written to the socket yet.
wrap(SqliteTurnRepository.prototype, 'markSent', null, 'afterSent');
// The receipt has come back and is about to be written down.
wrap(SqliteTurnRepository.prototype, 'markReceived', 'afterReceipt', null);
// The command is written to the socket; the hub dies before the receipt (the write gets a moment to leave).
const command = RunnerLink.prototype.command;
RunnerLink.prototype.command = function (this: RunnerLink, sent) {
  const receipt = command.call(this, sent);
  if (step === 'afterWrite') setImmediate(die);
  return receipt;
};

async function main(): Promise<void> {
  const fixture = JSON.parse(fixtureJson) as Fixture;
  const db = openDb(fixture);
  const sessions = createSessions(sessionsDeps(fixture, db));
  await sessions.service.send(Number(sessionId), { id, text });
  if (step === 'working') die();
  process.exit(0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
