// What the delivery does with a conversation that cannot take its answer, over a stand-in for the conversations and a
// clock the test moves.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SessionError, type SessionTurn } from '../sessions/Session';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { Action } from './Action';
import { ActionDelivery, type ActionDeliveryDeps } from './ActionDelivery';
import { ActionService } from './ActionService';
import { SqliteActionRepository } from './SqliteActionRepository';

let db: SqliteDatabase;
let actions: ActionService;
let delivery: ActionDelivery;
let session: number;
let thread: number;
let logged: string[];
/** The message IDs a send was tried with, in order. */
let tried: string[];
let written: Map<string, SessionTurn>;
let refusal: (commandId: string) => Error | null;
let turnOfCommand: ActionDeliveryDeps['sessions']['turnOfCommand'];

beforeEach(() => {
  vi.useFakeTimers();
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one')").run();
  const threads = new SqliteThreadRepository(db);
  thread = threads.create({ title: 't', projectId: 1 }).id;
  session = Number(db
    .prepare("INSERT INTO sessions (number, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (1, ?, 1, 'local', 'claude', 'h', '/w', 'default')")
    .run(thread).lastInsertRowid);
  actions = new ActionService(new SqliteActionRepository(db), threads, () => { void delivery.kick(); });
  logged = [];
  tried = [];
  written = new Map();
  refusal = () => null;
  turnOfCommand = (commandId) => written.get(commandId) ?? null;
  delivery = new ActionDelivery({
    actions,
    sessions: {
      send: async (sessionId, { id, kind }) => {
        tried.push(id);
        const refused = refusal(id);
        if (refused) throw refused;
        const turn = { sessionId, commandId: id, kind, state: 'running' } as SessionTurn;
        written.set(id, turn);
        return { turn, duplicate: false, resourceCheckSkipped: null };
      },
      turnOfCommand: (commandId) => turnOfCommand(commandId),
      commandState: () => 'received',
    },
    isWaitingForUser: () => false,
    isBlocked: () => false,
    warn: (message) => { logged.push(message); },
  });
});

afterEach(() => {
  delivery.stop();
  db.close();
  vi.useRealTimers();
});

function answered(): { action: Action; answerId: string } {
  const made = actions.create(thread, {
    requestId: randomUUID(), kind: 'confirm', title: 'Which way', irreversible: false, evidence: [{ type: 'reason', text: 'why' }],
    options: [{ id: 'a', label: 'Left' }, { id: 'b', label: 'Right' }],
  }, { sessionId: session, runId: null }).action;
  const answerId = randomUUID();
  actions.answer(made.id, { rev: made.rev, answer: { action: 'choose', optionId: 'a' }, answerId });
  return { action: made, answerId };
}

const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);
const now = ({ action }: { action: Action }) => actions.require(action.id);

describe('an answer that cannot be handed over', () => {
  it('is closed with the reason when it cannot be put into words, and the one behind it goes', async () => {
    const broken = answered();
    const next = answered();
    // An option the action does not have.
    db.prepare('UPDATE actions SET answer = ? WHERE id = ?').run('{"action":"choose","optionId":"z"}', broken.action.id);
    delivery.start();
    await seconds(600);
    expect(now(broken)).toMatchObject({ state: 'done', deliveredAt: null, deliveryReason: 'unwritable_answer' });
    expect(now(next)).toMatchObject({ state: 'done', deliveryReason: null });
    expect(tried).toEqual([next.answerId]);
    expect(logged).toHaveLength(1);
  });

  it('is given up after failing several times in a row with nothing written, warned once', async () => {
    const failing = answered();
    const next = answered();
    refusal = (id) => (id === failing.answerId ? new Error('disk') : null);
    delivery.start();
    await seconds(600);
    expect(now(failing)).toMatchObject({ state: 'done', deliveredAt: null, deliveryReason: 'send_failed' });
    expect(now(next)).toMatchObject({ state: 'done', deliveryReason: null });
    // 0, 5, 15, 35, 75, 155, 315 s: the first try after five minutes of failing is the last.
    expect(tried).toEqual([...Array<string>(7).fill(failing.answerId), next.answerId]);
    expect(logged).toHaveLength(1);
  });

  it('is not given up for tries that follow each other closely', async () => {
    const failing = answered();
    refusal = () => new Error('busy');
    delivery.start();
    for (let change = 0; change < 20; change += 1) {
      delivery.conversationChanged(session);
      await seconds(0);
    }
    expect(tried.length).toBeGreaterThan(5);
    expect(now(failing)).toMatchObject({ state: 'answered', deliveryReason: 'error' });
  });

  it('is never given up while whether it was written cannot be told', async () => {
    const unknown = answered();
    turnOfCommand = () => { throw new Error('unreadable'); };
    delivery.start();
    await seconds(3600);
    expect(now(unknown).state).toBe('answered');
    expect(tried).toEqual([]);
    expect(logged).toHaveLength(1);
  });
});

describe('a conversation that keeps refusing', () => {
  beforeEach(() => {
    refusal = () => new SessionError(409, 'needs_resolution', 'x');
  });

  it('is tried less and less often, up to every five minutes', async () => {
    answered();
    delivery.start();
    await seconds(600);
    // 0, 5, 15, 35, 75, 155, 315 s.
    expect(tried).toHaveLength(7);
    await seconds(600);
    // 615, 915 s.
    expect(tried).toHaveLength(9);
  });

  it.each(['too_many_conversations', 'open_elsewhere'])('is tried at least every 30 seconds while it waits for %s', async (reason) => {
    refusal = () => new SessionError(409, reason, 'x');
    const waiting = answered();
    delivery.start();
    // Just after a try of the doubling waits (615 s): the next of those would be minutes away.
    await seconds(620);
    refusal = () => null;
    await seconds(30);
    expect(now(waiting)).toMatchObject({ state: 'done', deliveryReason: null });
  });

  it('is looked at again at once when something of it changes', async () => {
    const waiting = answered();
    delivery.start();
    await seconds(600);
    const before = tried.length;
    refusal = () => null;
    delivery.conversationChanged(session);
    await seconds(0);
    expect(tried).toHaveLength(before + 1);
    expect(now(waiting)).toMatchObject({ state: 'done', deliveryReason: null });
  });

  it('starts over at the short wait when the reason changes', async () => {
    answered();
    delivery.start();
    await seconds(600);
    refusal = () => new SessionError(409, 'earlier_pending', 'x');
    delivery.conversationChanged(session);
    await seconds(0);
    const before = tried.length;
    await seconds(5);
    expect(tried).toHaveLength(before + 1);
  });
});
