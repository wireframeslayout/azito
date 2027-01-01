import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { actionAnswerSchema } from '@azito/contract';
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
  source = actionSource({ actions, threads, warn: () => {} });
  service = new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db), sources: { action: source, session_request: source, wiki_proposal: source, run_decision: source, execution_approval: source, run_step: source, run_item: source, automation_fire: source }, blocked: () => null,
    clock, delayMs: 5000, changed: () => {}, warn: () => {},
  });
});

afterEach(() => {
  service.stop();
  db.close();
});

const hold = (answer: ActionAnswer = ANSWER) => service.hold({ id: ID, source: 'action', itemId: '1', rev: '1', answer }, OPERATOR_PRINCIPAL);

describe('the ledger as a source', () => {
  it('lists the open actions', () => {
    expect(source.list()).toMatchObject([{ itemId: '1', threadId, projectId: null, title: 'do it', open: true, rev: '1' }]);
  });

  it('writes the held answer into the ledger, once for the same ID', async () => {
    hold();
    expect(actions.require(1).state).toBe('open');
    await clock.advance(5000);
    expect(actions.require(1)).toMatchObject({ state: 'done', answer: ANSWER });
    await expect(source.answer('1', { rev: '1', answer: ANSWER, answerId: ID, actor: OPERATOR_PRINCIPAL })).resolves.toBeUndefined();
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

describe('a confirmation as an item', () => {
  const make = (extra: object) => actions.create(threadId, {
    requestId: '7c9e6679-7425-40de-944b-e07fc1f90ae7', kind: 'confirm', title: 'which', irreversible: false,
    evidence: [{ type: 'reason', text: 'because' }], options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }], ...extra,
  }, { sessionId: null, runId: null }).action;

  it('offers the recommended option first and keeps the order of the others', () => {
    const { id } = make({ recommended: 'c' });
    const item = source.read(String(id))!;
    expect(item).toMatchObject({ kind: 'confirm', openFirst: false, sessionId: null });
    expect(item.choices.map((choice) => [choice.id, choice.recommended])).toEqual([['c', true], ['a', false], ['b', false]]);
    for (const choice of item.choices) {
      expect(() => source.check(String(id), actionAnswerSchema.parse(choice.answer))).not.toThrow();
    }
  });

  it('has what cannot be undone opened first', () => {
    const { id } = make({ irreversible: true });
    expect(source.read(String(id))).toMatchObject({ irreversible: true, openFirst: true });
  });

  it('takes a note with any choice, and by itself', () => {
    const { id } = make({ recommended: 'c' });
    const item = source.read(String(id))!;
    expect(item.commentable).toBe('alone');
    for (const choice of item.choices) {
      expect(() => source.check(String(id), actionAnswerSchema.parse({ ...choice.answer, comment: 'note' }))).not.toThrow();
    }
    expect(() => source.check(String(id), actionAnswerSchema.parse({ action: 'comment', comment: 'note' }))).not.toThrow();
  });

  it('takes a note with a to-do, and not by itself', () => {
    const item = source.read('1')!;
    expect(item.commentable).toBe('with_choice');
    expect(() => source.check('1', actionAnswerSchema.parse({ ...item.choices[0].answer, comment: 'note' }))).not.toThrow();
    expect(() => source.check('1', actionAnswerSchema.parse({ action: 'comment', comment: 'note' }))).toThrow();
  });

  it('offers a to-do as done', async () => {
    const item = source.read('1')!;
    expect(item).toMatchObject({ kind: 'todo', choices: [{ id: 'done', label: '済み', labelKey: 'done', recommended: false, answer: { action: 'done' } }] });
    expect(() => source.check('1', actionAnswerSchema.parse(item.choices[0].answer))).not.toThrow();
    expect(await source.detail('1')).toMatchObject({ id: 1, evidence: [{ text: 'because' }] });
  });
});
