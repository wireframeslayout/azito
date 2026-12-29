import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

const opened: Database.Database[] = [];

afterEach(() => {
  while (opened.length > 0) opened.pop()!.close();
});

function beforeReferences(): Database.Database {
  const db = new Database(':memory:');
  opened.push(db);
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {}, 118);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  return db;
}

function addTask(db: Database.Database, id: number, source: string, sourceRef: string | null): void {
  db.prepare("INSERT INTO tasks (id, project_id, title, source, source_ref, created_at) VALUES (?, 1, 't', ?, ?, '2025-01-01 00:00:00')")
    .run(id, source, sourceRef);
}

function addRun(db: Database.Database, taskId: number, number: number, prUrl: string | null): void {
  db.prepare("INSERT INTO runs (task_id, number, pr_url, created_at) VALUES (?, ?, ?, ?)")
    .run(taskId, number, prUrl, `2025-02-0${number} 00:00:00`);
}

describe('migration 118: thread references', () => {
  it('makes a reference from each issue and each pull request, and changes neither', () => {
    const db = beforeReferences();
    addTask(db, 1, 'github', 'o/r#1');
    addRun(db, 1, 1, 'https://github.com/o/r/pull/2');
    addRun(db, 1, 2, 'https://github.com/o/r/pull/3');
    addTask(db, 2, 'local', null);
    addRun(db, 2, 1, 'https://github.com/o/r/pull/4');
    addRun(db, 2, 2, 'https://github.com/o/r/pull/4');
    addRun(db, 2, 3, null);
    addTask(db, 3, 'github', 'unreadable');
    // Taken away before it started: not read. One that started and was withdrawn is.
    addRun(db, 3, 1, 'https://github.com/o/r/pull/5');
    addRun(db, 3, 2, 'https://github.com/o/r/pull/6');
    db.prepare("UPDATE runs SET end_reason = 'withdrawn' WHERE task_id = 3").run();
    db.prepare("UPDATE runs SET started_at = created_at WHERE task_id = 3 AND number = 2").run();
    const tasksBefore = db.prepare('SELECT source, source_ref FROM tasks ORDER BY id').all();
    const runsBefore = db.prepare('SELECT pr_url FROM runs ORDER BY id').all();

    applyMigrations(db, {});

    const rows = db.prepare(
      'SELECT thread_id, kind, target_key, title, automatic, created_by_kind, created_by_id, created_at FROM thread_references ORDER BY thread_id, id',
    ).all();
    const made = (threadId: number, kind: string, key: string, createdAt: string) => ({
      thread_id: threadId, kind, target_key: key, title: '', automatic: 1, created_by_kind: 'system', created_by_id: null, created_at: createdAt,
    });
    expect(rows).toEqual([
      made(1, 'issue', 'github.com/o/r#1', '2025-01-01 00:00:00'),
      made(1, 'pull_request', 'github.com/o/r#2', '2025-02-01 00:00:00'),
      made(1, 'pull_request', 'github.com/o/r#3', '2025-02-02 00:00:00'),
      made(2, 'pull_request', 'github.com/o/r#4', '2025-02-01 00:00:00'),
      made(3, 'issue', 'raw:unreadable', '2025-01-01 00:00:00'),
      made(3, 'pull_request', 'github.com/o/r#6', '2025-02-02 00:00:00'),
    ]);
    expect(db.prepare('SELECT source, source_ref FROM tasks ORDER BY id').all()).toEqual(tasksBefore);
    expect(db.prepare('SELECT pr_url FROM runs ORDER BY id').all()).toEqual(runsBefore);
  });
});
