import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteThreadActivityRepository } from './activity/SqliteThreadActivityRepository';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';

let db: SqliteDatabase;
let threadId: number;
let number: number;

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one')").run();
  threadId = new SqliteThreadRepository(db).create({ title: 'Thread', projectId: 1 }).id;
  number = 0;
});
afterEach(() => db.close());

function addRun(status: string, endReason: string | null, reasons: Array<string | null>): void {
  number += 1;
  const run = db.prepare("INSERT INTO runs (task_id, number, status, engine, end_reason, ended_at) VALUES (?, ?, ?, 'steps', ?, datetime('now'))")
    .run(threadId, number, status, endReason).lastInsertRowid;
  reasons.forEach((reason, lane) => db.prepare(
    "INSERT INTO run_steps (run_id, step_id, attempt, lane, state, reason) VALUES (?, 'plan', 1, ?, 'cancelled', ?)",
  ).run(run, lane, reason));
}

const current = (): boolean | undefined => new SqliteThreadViewRepository(db).find(threadId)?.run?.stoppedByPerson;
const history = (): boolean[] => new SqliteThreadActivityRepository(db).page(threadId, 20, null, () => []).events
  .flatMap((event) => (event.kind === 'run_ended' ? [{ number: event.number, stopped: event.stoppedByPerson }] : []))
  .sort((a, b) => a.number - b.number)
  .map(({ stopped }) => stopped);

it.each([
  ['a person stopped it', 'failed', null, ['stopped_by_user'], true],
  ['a person stopped it while it waited after a failure', 'failed', null, ['done_elsewhere', 'stopped_by_user; max_retries'], true],
  ['the hub replaced it', 'failed', 'superseded', [], false],
  ['the hub ended it without a mark', 'failed', null, [null], false],
  ['it failed', 'failed', null, ['error: stopped_by_user'], false],
  ['it finished after a row was called off', 'review', null, ['stopped_by_user'], false],
  ['its thread was put away after a person stopped it', 'archived', null, ['stopped_by_user'], true],
  ['its thread was put away after it finished', 'archived', null, [], false],
  ['its thread was put away after it failed', 'archived', null, ['error'], false],
])('tells whether a person stopped the run: %s', (_name, status, endReason, reasons, stopped) => {
  addRun(status, endReason, reasons);
  expect(current()).toBe(stopped);
  expect(history()).toEqual([stopped]);
});

it('says of a thread what its newest run says, whatever the one before came to', () => {
  addRun('failed', null, ['error']);
  addRun('failed', null, ['stopped_by_user']);
  expect(current()).toBe(true);
  addRun('failed', null, ['error']);
  expect(current()).toBe(false);
  expect(history()).toEqual([false, true, false]);
});
