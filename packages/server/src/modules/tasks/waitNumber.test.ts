import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { runDecisionSource } from '../held-answers/sources/runDecisionSource';
import { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { waitNumberOfTask, waitNumbers } from './waitNumber';

let db: SqliteDatabase;
let taskId: number;
let runId: number;

const log = (content: Record<string, unknown>): void => {
  db.prepare("INSERT INTO execution_log (task_id, unit_id, type, content, run_id) VALUES (?, 1, 'status_change', ?, ?)")
    .run(taskId, JSON.stringify(content), runId);
};
const item = () => runDecisionSource({ db } as never).list()[0]!;

beforeEach(() => {
  db = openDatabase(':memory:');
  db.pragma('foreign_keys = OFF');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  taskId = new SqliteThreadRepository(db).create({ title: 't', projectId: 1 }).id;
  runId = Number(db.prepare("INSERT INTO runs (task_id, number, status, engine, started_at) VALUES (?, 1, 'running', 'legacy', datetime('now'))").run(taskId).lastInsertRowid);
});
afterEach(() => db.close());

describe('the number of a wait', () => {
  it('is another one for each of three questions with the same words, while what is answered reads the same', () => {
    db.prepare("UPDATE runs SET status = 'waiting_input', pending_questions = '[{\"text\":\"Go on?\"}]' WHERE id = ?").run(runId);
    const seen = [1, 2, 3].map(() => {
      log({ status: 'waiting_for_human' });
      const { waitNo, rev } = item();
      expect(waitNumberOfTask(db, taskId, 'waiting_for_human')).toBe(waitNo);
      return { waitNo, rev };
    });
    expect(new Set(seen.map((s) => s.waitNo)).size).toBe(3);
    expect(new Set(seen.map((s) => s.rev)).size).toBe(1);
  });

  it('is another one for the same plan sent back and written again', () => {
    db.prepare("UPDATE runs SET status = 'phase_review', plan_markdown = '# Plan' WHERE id = ?").run(runId);
    log({ status: 'phase_review' });
    const first = item();
    log({ status: 'plan_changes_requested' });
    log({ status: 'phase_review' });
    expect(item().waitNo).toBeGreaterThan(first.waitNo!);
    expect(item().rev).toBe(first.rev);
  });

  it('stays what it was when the same wait is told again', () => {
    log({ status: 'pending_approval', operation: 'execute' });
    const first = waitNumberOfTask(db, taskId, 'pending_approval');
    log({ status: 'pending_approval', operation: 'execute', reason: 'execution_pending_approval' });
    expect(waitNumberOfTask(db, taskId, 'pending_approval')).toBe(first);
  });

  it('reads the record from its newest line: a long one costs the hub no pause', () => {
    db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100000)
      INSERT INTO execution_log (task_id, unit_id, type, content, run_id) SELECT ?, 1, 'status_change', '{"status":"running"}', ? FROM n`).run(taskId, runId);
    log({ status: 'phase_review' });
    const from = performance.now();
    for (let i = 0; i < 200; i++) expect(waitNumbers(db, [{ runId, status: 'phase_review' }]).get(runId)).toBe(waitNumberOfTask(db, taskId, 'phase_review'));
    // 200 reads of the whole record would take many seconds.
    expect(performance.now() - from).toBeLessThan(2000);
  });

  it('is none where nothing was recorded, and for a status that is no wait', () => {
    log({ status: 'done' });
    expect(waitNumberOfTask(db, taskId, 'phase_review')).toBeUndefined();
    expect(waitNumberOfTask(db, taskId, 'done')).toBeUndefined();
  });
});
