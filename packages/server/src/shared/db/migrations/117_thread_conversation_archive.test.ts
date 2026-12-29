import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import * as migration from './117_thread_conversation_archive';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

/** The version before, with chats' threads of every kind. */
function before(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, migration.version);
  opened.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  db = opened;
  return opened;
}

const thread = (opened: Database.Database, id: number, origin: string | null = 'chat', parentId: number | null = null): void => {
  opened.prepare('INSERT INTO tasks (id, project_id, title, thread_origin, parent_id) VALUES (?, 1, ?, ?, ?)').run(id, 't', origin, parentId);
};

const chat = (opened: Database.Database, id: number, taskId: number, archivedAt: string | null): void => {
  opened
    .prepare("INSERT INTO sessions (id, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, archived_at) VALUES (?, ?, 1, 'local', 'claude', ?, '/tmp', 'default', ?, ?)")
    .run(id, taskId, `h${id}`, id, archivedAt);
};

const archived = (opened: Database.Database): number[] =>
  opened.prepare('SELECT id FROM tasks WHERE archived_at IS NOT NULL ORDER BY id').pluck().all() as number[];

describe('migration 117', () => {
  it('archives the chats\' threads that were left empty, and marks their last conversation only', () => {
    const opened = before();
    thread(opened, 1);
    chat(opened, 1, 1, '2026-01-01 00:00:00');
    chat(opened, 2, 1, '2026-01-02 00:00:00');
    thread(opened, 2);
    chat(opened, 3, 2, null);
    thread(opened, 3, 'thread');
    chat(opened, 4, 3, '2026-01-01 00:00:00');
    thread(opened, 4);
    chat(opened, 5, 4, '2026-01-01 00:00:00');
    opened.prepare("INSERT INTO runs (task_id, number, status) VALUES (4, 1, 'open')").run();
    thread(opened, 5);
    chat(opened, 6, 5, '2026-01-01 00:00:00');
    thread(opened, 6, 'thread', 5);
    thread(opened, 7);

    applyMigrations(opened, {});

    expect(archived(opened)).toEqual([1]);
    expect(opened.prepare('SELECT id FROM sessions WHERE archived_with_thread = 1').pluck().all()).toEqual([2]);
  });

  it('restores with the thread what was archived with it, and nothing else', () => {
    const opened = before();
    applyMigrations(opened, {});
    thread(opened, 1);
    chat(opened, 1, 1, '2026-01-01 00:00:00');
    chat(opened, 2, 1, '2026-01-02 00:00:00');
    opened.prepare('UPDATE sessions SET archived_with_thread = 1 WHERE id = 2').run();
    opened.prepare("UPDATE tasks SET archived_at = '2026-01-02 00:00:00' WHERE id = 1").run();

    opened.prepare('UPDATE tasks SET archived_at = NULL WHERE id = 1').run();

    expect(opened.prepare('SELECT id, archived_at, archived_with_thread FROM sessions ORDER BY id').all()).toEqual([
      { id: 1, archived_at: '2026-01-01 00:00:00', archived_with_thread: 0 },
      { id: 2, archived_at: null, archived_with_thread: 0 },
    ]);
  });
});
