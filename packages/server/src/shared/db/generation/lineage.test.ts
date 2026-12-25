import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TASK_STATUSES } from '../../../modules/tasks/TaskStatus';
import { FIXTURE_STATUSES, seedHardCases, type HardCases } from '../testing/hardCaseFixtures';
import { assertLineage, compareLineage, type LineageRule } from './lineage';

/** A move like the ones a generation makes: the results of each task go to a table of their own. */
const RULE: LineageRule = {
  name: 'task results',
  migration: 93,
  from: { table: 'tasks', key: 'id' },
  to: { table: 'moved', key: 'source_id' },
  owner: { from: 'id', to: 'task_id' },
  content: [{ from: 'status', to: 'status' }, { from: 'plan_markdown', to: 'plan' }],
  time: [{ from: 'created_at', to: 'started_at' }],
};

let db: Database.Database;
let cases: HardCases;

beforeEach(() => {
  db = new Database(':memory:');
  cases = seedHardCases(db);
  db.exec('CREATE TABLE moved (source_id INTEGER, task_id INTEGER, status TEXT, plan TEXT, started_at TEXT)');
  db.exec('INSERT INTO moved SELECT id, id, status, plan_markdown, created_at FROM tasks');
});

afterEach(() => db.close());

const problems = (): Array<[string, string, string | undefined]> => compareLineage(db, RULE).map((f) => [f.problem, f.key, f.column?.to]);

describe('lineage check', () => {
  it('is practised on a task of every status', () => {
    expect([...FIXTURE_STATUSES].sort()).toEqual([...TASK_STATUSES].sort());
    expect(Object.keys(cases.byStatus).sort()).toEqual([...TASK_STATUSES].sort());
  });

  it('passes a move that kept every value with its owner', () => {
    expect(problems()).toEqual([]);
    expect(() => assertLineage(db, [RULE])).not.toThrow();
  });

  it('finds two rows that swapped their content, which counts and bodies alone do not', () => {
    const a = cases.byStatus.review;
    const b = cases.byStatus.done;
    db.prepare("UPDATE moved SET plan = 'other' WHERE source_id = ?").run(a);
    db.prepare("UPDATE moved SET plan = 'secret-plan' WHERE source_id = ?").run(cases.byStatus.open);
    expect(problems()).toEqual(expect.arrayContaining([['content', String(a), 'plan'], ['content', String(cases.byStatus.open), 'plan']]));
    db.prepare('UPDATE moved SET task_id = CASE source_id WHEN ? THEN ? ELSE ? END WHERE source_id IN (?, ?)').run(a, b, a, a, b);
    expect(problems()).toEqual(expect.arrayContaining([['owner', String(a), 'task_id'], ['owner', String(b), 'task_id']]));
  });

  it.each([
    ['a row filed one id off', 'UPDATE moved SET task_id = task_id + 1 WHERE source_id = ?', 'owner'],
    ['a time that moved', "UPDATE moved SET started_at = datetime(started_at, '+1 second') WHERE source_id = ?", 'time'],
    ['a value that lost its type', "UPDATE moved SET status = CAST(status AS BLOB) WHERE source_id = ?", 'content'],
    ['a row that is gone', 'DELETE FROM moved WHERE source_id = ?', 'missing'],
    ['a row made twice', 'INSERT INTO moved SELECT * FROM moved WHERE source_id = ?', 'duplicate'],
    ['a row nothing was the source of', 'UPDATE moved SET source_id = source_id + 10000 WHERE source_id = ?', 'extra'],
  ])('finds %s', (_what, sql, problem) => {
    db.prepare(sql).run(cases.byStatus.review);
    expect(compareLineage(db, RULE).map((f) => f.problem)).toContain(problem);
  });

  it('names rows and columns in its error, never a value', () => {
    db.prepare("UPDATE moved SET plan = 'secret-other' WHERE source_id = ?").run(cases.byStatus.review);
    let message = '';
    try {
      assertLineage(db, [RULE]);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain(`content at row ${cases.byStatus.review} (tasks.plan_markdown -> moved.plan)`);
    expect(message).not.toContain('secret');
  });
});
