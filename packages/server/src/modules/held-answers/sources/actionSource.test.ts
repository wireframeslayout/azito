import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { ActionService } from '../../actions/ActionService';
import type { ActionAnswer } from '../../actions/Action';
import { SqliteActionRepository } from '../../actions/SqliteActionRepository';
import { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { HeldAnswerService } from '../HeldAnswerService';
import { SqliteHeldAnswerRepository } from '../SqliteHeldAnswerRepository';
import { FakeClock } from '../testing/fakeClock';
import { actionSource } from './actionSource';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ANSWER: ActionAnswer = { action: 'done', comment: 'secret-comment' };

let db: SqliteDatabase;
let actions: ActionService;
let clock: FakeClock;
let service: HeldAnswerService;
let source: ReturnType<typeof actionSource>;
let threadId: number;
let listenerFails: boolean;

beforeEach(() => {
  db = openDatabase(':memory:');
  const threads = new SqliteThreadRepository(db);
  threadId = threads.create({ title: 't', projectId: null }).id;
  listenerFails = false;
  actions = new ActionService(new SqliteActionRepository(db), threads, () => {
    if (listenerFails) throw new Error('listener broke');
  });
  actions.create(threadId, {
    requestId: '16fd2706-8baf-433b-82eb-8c7fada847da', kind: 'todo', title: 'do it', irreversible: false,
    evidence: [{ type: 'reason', text: 'because' }],
  }, { sessionId: null, runId: null });
  clock = new FakeClock();
  source = actionSource({ actions, threads });
  service = new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db), sources: { action: source, session_request: source }, blocked: () => null,
    clock, delayMs: 5000, changed: () => {}, warn: () => {},
  });
});

afterEach(() => {
  service.stop();
  db.close();
});

const hold = (answer: ActionAnswer = ANSWER) => service.hold({ id: ID, source: 'action', itemId: '1', rev: '1', answer });

describe('the ledger as a source', () => {
  it('lists the open actions', () => {
    expect(source.list()).toMatchObject([{ itemId: '1', threadId, projectId: null, title: 'do it', open: true, rev: '1' }]);
  });

  it('writes the held answer into the ledger, once for the same ID', async () => {
    hold();
    expect(actions.require(1).state).toBe('open');
    await clock.advance(5000);
    expect(actions.require(1)).toMatchObject({ state: 'done', answer: ANSWER });
    await expect(source.answer('1', { rev: '1', answer: ANSWER, answerId: ID })).resolves.toBeUndefined();
  });

  it('takes an answer as given when only the telling of it failed', async () => {
    hold();
    listenerFails = true;
    await clock.advance(5000);
    expect(actions.require(1)).toMatchObject({ state: 'done', answer: ANSWER });
    expect(service.list()).toEqual([]);
  });

  it('refuses at once an answer that does not fit the action', () => {
    expect(() => hold({ action: 'comment', comment: 'no' })).toThrow(expect.objectContaining({ status: 400, code: 'invalid_answer' }));
  });

  it.each<[string, () => void, string]>([
    ['edited', () => { actions.edit(1, { rev: 1, title: 'other' }); }, 'changed'],
    ['withdrawn', () => { actions.withdraw(1, 'not needed'); }, 'withdrawn'],
    ['answered first', () => { actions.answer(1, { rev: 1, answer: { action: 'done' }, answerId: 'another' }); }, 'already_answered'],
    ['deleted with its thread', () => { db.prepare('DELETE FROM tasks WHERE id = ?').run(threadId); }, 'not_found'],
  ])('returns the answer when the action was %s meanwhile', async (_name, happen, code) => {
    hold();
    happen();
    await clock.advance(5000);
    expect(service.list()).toMatchObject([{ state: 'returned', reasonCode: code, answer: ANSWER }]);
  });

  it('records the answer also when the thread was archived meanwhile', async () => {
    hold();
    db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(threadId);
    await clock.advance(5000);
    expect(actions.require(1).state).toBe('done');
    expect(service.list()).toEqual([]);
  });
});
