import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

const opened: Database.Database[] = [];
afterEach(() => { while (opened.length) opened.pop()!.close(); });

describe('migration 119: thread notes', () => {
  it('creates current and version tables with cascading thread foreign keys', () => {
    const db = new Database(':memory:');
    opened.push(db);
    db.pragma('foreign_keys = ON');
    applyMigrations(db, {}, 119);
    db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
    db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'thread')").run();
    applyMigrations(db, {});
    for (const table of ['thread_notes', 'thread_note_versions']) {
      expect(db.pragma(`foreign_key_list(${table})`)).toEqual([expect.objectContaining({ table: 'tasks', on_delete: 'CASCADE' })]);
    }
    expect(db.pragma('table_info(thread_note_versions)')).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'thread_id', pk: 1 }), expect.objectContaining({ name: 'version', pk: 2 }),
    ]));
    db.prepare("INSERT INTO thread_notes VALUES (1, 'now', 1, 'operator', NULL, '2026-01-01')").run();
    db.prepare("INSERT INTO thread_note_versions VALUES (1, 1, 'now', 'operator', NULL, '2026-01-01')").run();
    db.prepare('DELETE FROM tasks WHERE id = 1').run();
    expect(db.prepare('SELECT * FROM thread_notes').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM thread_note_versions').all()).toEqual([]);
  });
});
