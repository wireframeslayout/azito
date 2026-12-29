// The hub's part, in a process of its own: sends one message, or answers one request, and is killed (SIGKILL) at the
// named step.
// usage: hubRole.ts <fixture json> <session id> <message id> <text> <step> [typed|notice]
//        hubRole.ts <fixture json> <session id> <request id> <answer json> beforeRespond|afterRespond
import { createSessions } from '../createSessions';
import { RunnerLink } from '../host/RunnerLink';
import { SqliteTurnRepository } from '../SqliteTurnRepository';
import { openDb, sessionsDeps, type Fixture } from './sessionHarness';

const [fixtureJson, sessionId, id, text, step, kind = 'typed'] = process.argv.slice(2);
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

// The answer is written down; the hub dies before, or just after, it is written to the runner's socket.
const respond = RunnerLink.prototype.respond;
RunnerLink.prototype.respond = function (this: RunnerLink, requestId, response) {
  if (step === 'beforeRespond') die();
  respond.call(this, requestId, response);
  if (step === 'afterRespond') setImmediate(die);
};

async function main(): Promise<void> {
  const fixture = JSON.parse(fixtureJson) as Fixture;
  const db = openDb(fixture);
  const sessions = createSessions(sessionsDeps(fixture, db));
  if (step.endsWith('Respond')) {
    await sessions.service.answer(Number(sessionId), Number(id), JSON.parse(text), null);
    await new Promise((resolve) => setTimeout(resolve, 5000));
  } else {
    await sessions.service.send(Number(sessionId), { id, text, kind: kind === 'notice' ? 'notice' : 'typed' });
  }
  if (step === 'working') die();
  process.exit(0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
