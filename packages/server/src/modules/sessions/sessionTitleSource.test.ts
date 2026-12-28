import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../shared/db/Database';
import { SqliteSessionRepository } from './SqliteSessionRepository';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

describe('who a name of a chat is from', () => {
  it('takes a name written without a source, as an older hub does, for the user\'s', () => {
    const opened = new Database(':memory:');
    applyMigrations(opened, {});
    db = opened;
    opened.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
    opened.prepare("INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, number) VALUES (1, 'local', 'claude', 'h', '/tmp', 'default', 1)").run();
    const { id } = opened.prepare('SELECT id FROM sessions').get() as { id: number };
    const sessions = new SqliteSessionRepository(opened);
    const row = () => opened.prepare('SELECT title, title_source FROM sessions').get();

    sessions.nameIfUnnamed(id, '最初の 1 行');
    opened.prepare("UPDATE sessions SET title = title, model = 'opus' WHERE id = ?").run(id);
    expect(row()).toEqual({ title: '最初の 1 行', title_source: 'first_message' });

    opened.prepare("UPDATE sessions SET title = '私の名前' WHERE id = ?").run(id);
    expect(sessions.nameByTitle(id, '作られた題名')).toBe(false);
    expect(row()).toEqual({ title: '私の名前', title_source: 'user' });
  });

  it('leaves the names AZITO makes by itself as they are', () => {
    const opened = new Database(':memory:');
    applyMigrations(opened, {});
    db = opened;
    opened.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
    opened.prepare("INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, number) VALUES (1, 'local', 'claude', 'h', '/tmp', 'default', 1)").run();
    const { id } = opened.prepare('SELECT id FROM sessions').get() as { id: number };
    const sessions = new SqliteSessionRepository(opened);
    sessions.nameIfUnnamed(id, '最初の 1 行');
    expect(sessions.nameByTitle(id, '作られた題名')).toBe(true);
    expect(opened.prepare('SELECT title, title_source FROM sessions').get()).toEqual({ title: '作られた題名', title_source: 'generated' });
  });
});
