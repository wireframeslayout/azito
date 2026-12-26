// What a start waits for before anything runs (that the machine is ready, the server's lock) may fail after the hub has
// stopped: the message is not marked failed for it, and the next hub delivers it.
import { randomUUID } from 'crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSessions, type SessionsDeps } from './createSessions';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';
import { createFixture, destroyFixture, newConversation, openDb, sessionsDeps, startHarness, until, type Fixture } from './testing/sessionHarness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const { ready } = vi.hoisted(() => ({ ready: { ask: async (): Promise<void> => {} } }));
vi.mock('./serverReady', () => ({ assertServerReady: () => ready.ask() }));

let fixture: Fixture;
let session: number;
beforeEach(async () => {
  ready.ask = async () => {};
  fixture = createFixture();
  const hub = await startHarness(fixture);
  session = await newConversation(hub.sessions, fixture);
  // Accepted by a hub that ended before it could deliver.
  const { generation } = new SqliteSessionRepository(hub.db).find(session)!;
  new SqliteTurnRepository(hub.db).record({ id: randomUUID(), sessionId: session, generation, kind: 'user', body: 'hello' });
  hub.close();
});
afterEach(() => destroyFixture(fixture));

it.each([
  ['that the machine is ready', (_deps: SessionsDeps, ask: () => Promise<never>) => { ready.ask = ask; }],
  ["the server's lock", (deps: SessionsDeps, ask: () => Promise<never>) => { deps.serverLock = { withLock: ask } as unknown as SessionsDeps['serverLock']; }],
])('leaves the message as it is when %s cannot be told after the stop', async (_name, hold) => {
  const db = openDb(fixture);
  const deps = sessionsDeps(fixture, db);
  let fail!: () => void;
  let asked = false;
  const held = new Promise<never>((_resolve, reject) => { fail = () => reject(new Error('the connection was lost')); });
  hold(deps, () => { asked = true; return held; });
  const next = createSessions(deps);
  const recovering = next.recover().catch(() => undefined);
  await until(() => asked, 'the question');
  await next.stop();
  fail();
  await recovering;
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(db.prepare('SELECT state FROM session_turns WHERE session_id = ?').get(session)).toEqual({ state: 'accepted' });
  db.close();
});
