import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../shared/db/Database';
import { SqliteSessionRepository } from './SqliteSessionRepository';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function opened(): SqliteDatabase {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  applyMigrations(database, {});
  database.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db = database;
  return database;
}

type SqliteDatabase = Database.Database;

function addWindow(database: Database.Database): number {
  return Number(database.prepare("INSERT INTO windows (owner_type, project_id, server_name, tmux_target) VALUES ('project', 1, 'local', ?)").run(`local:${Math.random()}`).lastInsertRowid);
}

function newSession(harnessSessionId: string): Parameters<SqliteSessionRepository['create']>[0] {
  return { taskId: null, projectId: 1, serverName: 'local', harnessSessionId, cwd: '/tmp', configDir: null, model: null, effort: null, permissionMode: 'default' };
}

describe('SqliteSessionRepository numbers', () => {
  it('gives a new chat the next number shared with windows', () => {
    const database = opened();
    const repo = new SqliteSessionRepository(database);
    expect(addWindow(database)).toBe(1);
    expect(repo.create(newSession('a')).number).toBe(2);
    expect(addWindow(database)).toBe(3);
    expect(repo.create(newSession('b')).number).toBe(4);
  });

  it('never reuses a number after the chat is deleted or archived', () => {
    const database = opened();
    const repo = new SqliteSessionRepository(database);
    const first = repo.create(newSession('a'));
    const second = repo.create(newSession('b'));
    expect(second.number).toBe(first.number + 1);
    repo.archive(second.id);
    database.prepare('DELETE FROM sessions WHERE id = ?').run(first.id);
    expect(repo.create(newSession('c')).number).toBe(second.number + 1);
  });

  it('keeps its number when settings change', () => {
    const database = opened();
    const repo = new SqliteSessionRepository(database);
    const created = repo.create(newSession('a'));
    repo.update(created.id, { title: 'named', model: 'opus', effort: 'high', permissionMode: 'default' });
    expect(repo.find(created.id)?.number).toBe(created.number);
  });

  it('says so when a row has no number', () => {
    const database = opened();
    const repo = new SqliteSessionRepository(database);
    const id = Number(database.prepare("INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (1, 'local', 'claude', 'a', '/tmp', 'default')").run().lastInsertRowid);
    expect(() => repo.find(id)).toThrow(`Session ${id} has no number`);
  });
});
