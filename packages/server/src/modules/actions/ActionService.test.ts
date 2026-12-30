import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteTurnRepository } from '../sessions/SqliteTurnRepository';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { ThreadError } from '../threads/Thread';
import { ActionError, type Action, type ActionOrigin, type NewAction } from './Action';
import { ActionService } from './ActionService';
import { SqliteActionRepository } from './SqliteActionRepository';

let db: SqliteDatabase;
let threads: SqliteThreadRepository;
let service: ActionService;
let changes: Action[];
let thread: number;
let loose: number;

const nobody: ActionOrigin = { sessionId: null, runId: null };
const reason = { type: 'reason' as const, text: 'why' };

function input(change: Partial<NewAction> = {}): NewAction {
  return {
    requestId: randomUUID(), kind: 'confirm', title: 'Which one', irreversible: false, evidence: [reason],
    options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], ...change,
  };
}

const make = (change: Partial<NewAction> = {}, at = thread, origin = nobody): Action => service.create(at, input(change), origin).action;

function session(): number {
  const made = db
    .prepare("INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (?, 1, 'local', 'claude', ?, '/w', 'default')")
    .run(thread, randomUUID());
  return Number(made.lastInsertRowid);
}

function refusal(work: () => unknown): { code: string; details?: Record<string, unknown> } {
  try {
    work();
  } catch (err) {
    if (err instanceof ActionError) return { code: err.code, details: err.details };
    if (err instanceof ThreadError) return { code: err.code };
    throw err;
  }
  throw new Error('accepted');
}

const choose = { action: 'choose' as const, optionId: 'a' };
const answerWith = (id: number, answerId = 'answer-1', rev = 1) => service.answer(id, { rev, answer: choose, answerId });
const count = () => (db.prepare('SELECT COUNT(*) AS n FROM actions').get() as { n: number }).n;
const ids = (actions: Action[]) => actions.map((action) => action.id);

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one')").run();
  threads = new SqliteThreadRepository(db);
  changes = [];
  service = new ActionService(new SqliteActionRepository(db), threads, (action) => changes.push(action));
  thread = threads.create({ title: 'in a project', projectId: 1 }).id;
  loose = threads.create({ title: 'no project', projectId: null }).id;
});

afterEach(() => db.close());

describe('what a caller inside the hub may hand over', () => {
  it('refuses a request without a proper id, and knows the same id in any case', () => {
    expect(refusal(() => service.create(thread, input({ requestId: '' }), nobody)).code).toBe('invalid_action');
    expect(refusal(() => service.create(thread, { ...input(), requestId: undefined } as unknown as NewAction, nobody)).code).toBe('invalid_action');
    const requestId = randomUUID();
    const first = make({ requestId });
    expect(service.create(thread, input({ requestId: requestId.toUpperCase() }), nobody)).toMatchObject({ created: false, action: { id: first.id } });
    expect(count()).toBe(1);
  });

  it.each(['\u200b', '\u3164', '\0', ' \u3000\ufeff'])('takes text that shows nothing (%j) for no reason at all', (text) => {
    expect(refusal(() => make({ evidence: [{ type: 'reason', text }] })).code).toBe('evidence_required');
  });

  it('refuses an answer that is blank or holds more than an answer', () => {
    const { id } = make();
    for (const answer of [{ action: 'comment', comment: '  ' }, { action: 'choose', optionId: 'a', more: 1 }]) {
      expect(refusal(() => service.answer(id, { rev: 1, answer: answer as never, answerId: 'x' })).code).toBe('invalid_answer');
    }
    expect(service.require(id).state).toBe('open');
  });

  it('keeps the kind, and takes a field without a value for no change', () => {
    const { id, rev } = make();
    expect(refusal(() => service.edit(id, { rev, kind: 'todo', options: [], recommended: null } as never)).code).toBe('invalid_action');
    const options = [{ id: 'a', label: 'A', description: undefined }, { id: 'b', label: 'B' }];
    expect(service.edit(id, { rev, options }).rev).toBe(rev);
  });
});

describe('create', () => {
  it('makes an open action at rev 1, in a thread with or without a project', () => {
    for (const at of [thread, loose]) {
      expect(make({}, at)).toMatchObject({
        threadId: at, state: 'open', rev: 1, detail: '', recommended: null, blocks: null, sessionId: null, runId: null, answer: null,
      });
    }
    expect(changes).toHaveLength(2);
  });

  it('gives a to-do no options', () => {
    expect(make({ kind: 'todo', options: undefined })).toMatchObject({ options: [], recommended: null });
  });

  it('leaves nothing behind when refused', () => {
    expect(refusal(() => make({ evidence: [] })).code).toBe('evidence_required');
    expect(refusal(() => make({ evidence: undefined })).code).toBe('evidence_required');
    expect(count()).toBe(0);
    expect(changes).toEqual([]);
  });

  it('returns the first one for the same requestId, even after the thread was archived', () => {
    const sent = input();
    const first = service.create(thread, sent, nobody);
    threads.markArchived(thread, false);
    expect(service.create(thread, sent, nobody)).toEqual({ action: first.action, created: false });
    expect(count()).toBe(1);
    expect(changes).toHaveLength(1);
  });

  it('refuses a requestId used in another thread', () => {
    const sent = input();
    service.create(thread, sent, nobody);
    expect(refusal(() => service.create(loose, sent, nobody)).code).toBe('id_reused');
  });

  it('refuses a missing and an archived thread', () => {
    expect(refusal(() => make({}, 9999)).code).toBe('thread_not_found');
    threads.markArchived(thread, false);
    expect(refusal(() => make()).code).toBe('thread_archived');
    expect(count()).toBe(0);
  });
});

describe('edit', () => {
  it('moves rev by one for a change, and not for the same content', () => {
    const action = make();
    const edited = service.edit(action.id, { rev: 1, title: 'Other' });
    expect(edited).toMatchObject({ rev: 2, title: 'Other', evidence: action.evidence, options: action.options });
    expect(service.edit(action.id, { rev: 2, title: 'Other', evidence: [reason] }).rev).toBe(2);
    expect(changes).toHaveLength(2);
  });

  it('checks the content it would leave', () => {
    const action = make();
    expect(refusal(() => service.edit(action.id, { rev: 1, evidence: [] })).code).toBe('evidence_required');
    expect(refusal(() => service.edit(action.id, { rev: 1, options: [{ id: 'a', label: 'A' }] })).code).toBe('invalid_action');
    expect(service.find(action.id)).toEqual(action);
  });

  it('refuses an old rev with the action as it is now, for edits and answers', () => {
    const action = make();
    const now = service.edit(action.id, { rev: 1, title: 'Other' });
    for (const stale of [() => service.edit(action.id, { rev: 1, title: 'Third' }), () => answerWith(action.id)]) {
      expect(refusal(stale)).toEqual({ code: 'action_changed', details: { action: now } });
    }
    expect(service.find(action.id)).toEqual(now);
  });
});

describe('states', () => {
  it('open + answer is done without a conversation', () => {
    const action = make();
    expect(answerWith(action.id)).toMatchObject({ state: 'done', answer: choose, rev: 1, answeredAt: expect.any(String), deliveredAt: null });
    expect(changes.at(-1)?.state).toBe('done');
  });

  it('open + answer is answered with a conversation', () => {
    const action = make({}, thread, { sessionId: session(), runId: null });
    expect(answerWith(action.id)).toMatchObject({ state: 'answered', rev: 1 });
  });

  it('open + withdraw is withdrawn, with the reason', () => {
    const action = make();
    expect(service.withdraw(action.id, 'not needed')).toMatchObject({ state: 'withdrawn', withdrawnReason: 'not needed', rev: 1 });
  });

  it('needs a reason to withdraw', () => {
    const action = make();
    expect(refusal(() => service.withdraw(action.id, '  ')).code).toBe('invalid_action');
    expect(service.find(action.id)?.state).toBe('open');
  });

  const reach: Record<'answered' | 'done' | 'withdrawn', () => number> = {
    answered: () => answerWith(make({}, thread, { sessionId: session(), runId: null }).id, 'first').id,
    done: () => answerWith(make().id, 'first').id,
    withdrawn: () => service.withdraw(make().id, 'no').id,
  };

  describe.each(['answered', 'done', 'withdrawn'] as const)('%s', (state) => {
    it.each([
      ['answer', (id: number) => answerWith(id, 'second')],
      ['edit', (id: number) => service.edit(id, { rev: 1, title: 'x' })],
      ['withdraw', (id: number) => service.withdraw(id, 'again')],
    ])('refuses to %s', (_name, work) => {
      const id = reach[state]();
      const before = service.find(id);
      expect(refusal(() => work(id))).toEqual({ code: 'action_not_open', details: { state } });
      expect(service.find(id)).toEqual(before);
    });
  });
});

describe('answer', () => {
  it('takes the same answerId again as the same success, once', () => {
    const action = make();
    const first = answerWith(action.id);
    expect(answerWith(action.id)).toEqual(first);
    expect(changes).toHaveLength(2);
  });

  it('writes nothing for an answer that does not fit', () => {
    const action = make({ kind: 'todo', options: [] });
    expect(refusal(() => answerWith(action.id)).code).toBe('invalid_answer');
    expect(service.find(action.id)).toEqual(action);
  });

  it('takes an answer for an archived thread', () => {
    const action = make();
    threads.markArchived(thread, false);
    expect(answerWith(action.id).state).toBe('done');
  });

  it('refuses an action that does not exist', () => {
    expect(refusal(() => answerWith(9999)).code).toBe('action_not_found');
  });
});

describe('lists', () => {
  it('has the open ones oldest first, without those of archived threads until they are restored', () => {
    const first = make();
    const second = make({}, loose);
    const third = make();
    expect(ids(service.openItems(() => {}))).toEqual(ids([first, second, third]));
    expect(ids(service.list({ threadId: loose, state: 'open' }))).toEqual([second.id]);
    threads.markArchived(thread, false);
    expect(ids(service.openItems(() => {}))).toEqual([second.id]);
    expect(service.list({ threadId: thread, state: 'open' })).toEqual([]);
    threads.markUnarchived(thread);
    expect(ids(service.openItems(() => {}))).toEqual(ids([first, second, third]));
  });

  it('has the closed ones newest first, at most 100', () => {
    const made = Array.from({ length: 101 }, () => service.withdraw(make().id, 'no').id);
    make();
    expect(ids(service.list({ state: 'closed' }))).toEqual(made.slice(1).reverse());
    expect(service.list({ threadId: loose, state: 'closed' })).toEqual([]);
  });

  it('puts what was closed last first, however long ago it was made', () => {
    const old = service.withdraw(make().id, 'no');
    const newer = service.withdraw(make().id, 'no');
    db.prepare("UPDATE actions SET updated_at = datetime('now', '-1 day') WHERE id = ?").run(newer.id);
    expect(ids(service.list({ state: 'closed' }))).toEqual([old.id, newer.id]);
    const first = make();
    answerWith(first.id);
    db.prepare("UPDATE actions SET answered_at = datetime('now', '+1 day') WHERE id = ?").run(first.id);
    expect(ids(service.list({ state: 'closed' }))[0]).toBe(first.id);
  });

  it('has the closed ones of a thread with those of its sub-threads, and of a sub-thread its own', () => {
    const sub = threads.create({ title: 'under it', projectId: 1, parentId: thread }).id;
    const own = service.withdraw(make().id, 'no');
    const under = service.withdraw(make({}, sub).id, 'no');
    service.withdraw(make({}, loose).id, 'no');
    expect(ids(service.list({ threadId: thread, state: 'closed' }))).toEqual([under.id, own.id]);
    expect(ids(service.list({ threadId: sub, state: 'closed' }))).toEqual([under.id]);
  });

  it('loses the actions of a deleted thread', () => {
    make();
    db.prepare('DELETE FROM tasks WHERE id = ?').run(thread);
    expect(count()).toBe(0);
  });
});

describe('ActionService.create of a conversation', () => {
  it('gives a conversation only its own action by requestId; the API reads any of the thread', () => {
    const origin = { sessionId: session(), runId: null };
    const requestId = randomUUID();
    const made = make({ requestId }, thread, origin);
    expect(service.create(thread, input({ requestId }), origin).created).toBe(false);
    expect(service.create(thread, input({ requestId }), nobody).action.id).toBe(made.id);
    expect(refusal(() => make({ requestId }, thread, { sessionId: session(), runId: null })).code).toBe('id_reused');
  });

  it('asks before inserting a new one, and writes nothing when that refuses', () => {
    const requestId = randomUUID();
    const refuse = () => { throw new ActionError(409, 'full', 'full'); };
    expect(refusal(() => service.create(thread, input({ requestId }), nobody, refuse)).code).toBe('full');
    expect(count()).toBe(0);
    make({ requestId });
    expect(service.create(thread, input({ requestId }), nobody, refuse).created).toBe(false);
  });
});

describe('delivery of answers', () => {
  const answered = (answerId: string): Action => {
    const action = make({}, thread, { sessionId: session(), runId: null });
    return answerWith(action.id, answerId);
  };
  const stamp = (id: number) => db.prepare('SELECT updated_at FROM actions WHERE id = ?').pluck().get(id);
  const unreadable = () => { throw new Error('a row cannot be read'); };

  it('lists what waits in the order it was answered, with the ID of each answer', () => {
    const first = make({}, thread, { sessionId: session(), runId: null });
    const second = make({}, thread, { sessionId: session(), runId: null });
    answerWith(second.id, 'y');
    answerWith(first.id, 'x');
    db.prepare("UPDATE actions SET answered_at = '2026-01-01 00:00:00' WHERE state = 'answered'").run();
    expect(service.undelivered(unreadable).map(({ action, commandId }) => [action.id, commandId])).toEqual([[second.id, 'y'], [first.id, 'x']]);
  });

  it.each([
    ['markDelivered', (id: number) => service.markDelivered(id), { state: 'done', deliveredAt: expect.any(String), deliveryReason: null }],
    ['markUndeliverable', (id: number) => service.markUndeliverable(id, 'archived'), { state: 'done', deliveredAt: null, deliveryReason: 'archived' }],
    ['setDeliveryReason', (id: number) => service.setDeliveryReason(id, 'in_terminal'), { state: 'answered', deliveredAt: null, deliveryReason: 'in_terminal' }],
  ])('%s writes once, tells once and leaves updatedAt', (_name, write, expected) => {
    const action = answered('z');
    db.prepare("UPDATE actions SET updated_at = '2026-01-01 00:00:00' WHERE id = ?").run(action.id);
    changes = [];
    write(action.id);
    write(action.id);
    expect(service.require(action.id)).toMatchObject(expected);
    expect(changes).toHaveLength(1);
    expect(stamp(action.id)).toBe('2026-01-01 00:00:00');
  });

  it('follows the messages of turns not over or over within the last day, and no older ones', () => {
    const turns = new SqliteTurnRepository(db);
    const handed = (answerId: string): Action => {
      const action = answered(answerId);
      turns.record({ id: answerId, sessionId: action.sessionId!, generation: 1, kind: 'user', body: 'x', turnKind: 'answer' });
      service.markDelivered(action.id);
      return action;
    };
    const [old, recent, open] = [handed('old'), handed('recent'), handed('open')];
    turns.finish('old', 'broken', 'runner_lost');
    turns.finish('recent', 'broken', 'runner_lost');
    db.prepare("UPDATE session_turns SET ended_at = datetime('now', '-2 days') WHERE command_id = 'old'").run();
    db.prepare("UPDATE session_turns SET created_at = datetime('now', '-3 days') WHERE command_id = 'open'").run();

    expect(new SqliteActionRepository(db).followed().map(({ id }) => id).sort()).toEqual([recent.id, open.id].sort());
    service.followMessages();
    expect([old, recent, open].map(({ id }) => service.require(id).deliveryReason)).toEqual([null, 'runner_lost', null]);
  });

  it('writes nothing on an action that waits for no delivery', () => {
    const open = make();
    changes = [];
    service.markDelivered(open.id);
    service.markUndeliverable(open.id, 'archived');
    service.setDeliveryReason(open.id, 'archived');
    expect(changes).toEqual([]);
    expect(service.require(open.id)).toMatchObject({ state: 'open', deliveryReason: null });
  });
});
