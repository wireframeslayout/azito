import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import * as titleSource from './104_session_title_source';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

describe('migration 104: where the name of a chat came from', () => {
  it('leaves the names of chats that are already there as they are, with no source', () => {
    const opened = new Database(':memory:');
    opened.pragma('foreign_keys = ON');
    applyMigrations(opened, {}, titleSource.version);
    opened.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
    opened.prepare("INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, title) VALUES (1, 'local', 'claude', 'h', '/tmp', 'default', 1, '既にある名前')").run();
    db = opened;

    applyMigrations(opened, {});

    expect(opened.prepare('SELECT title, title_source FROM sessions WHERE harness_session_id = ?').get('h')).toEqual({ title: '既にある名前', title_source: null });
  });
});
