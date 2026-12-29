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
  return { taskId: null, projectId: 1, serverName: 'local', harness: 'claude', harnessSessionId, cwd: '/tmp', configDir: null, model: null, effort: null, permissionMode: 'default' };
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

describe('SqliteSessionRepository titles', () => {
  it('remembers where a title came from and replaces only a name made from the first message', () => {
    const database = opened();
    const repo = new SqliteSessionRepository(database);
    const chat = repo.create(newSession('a'));
    expect(chat).toMatchObject({ title: null, titleSource: null });

    repo.nameIfUnnamed(chat.id, '最初の発言');
    expect(repo.find(chat.id)).toMatchObject({ title: '最初の発言', titleSource: 'first_message' });

    // A settings save sends the current name back: that is not a person naming it.
    repo.update(chat.id, { title: '最初の発言', model: 'opus', effort: null, permissionMode: 'default' });
    expect(repo.find(chat.id)).toMatchObject({ title: '最初の発言', titleSource: 'first_message' });

    expect(repo.nameByTitle(chat.id, '整理した題名')).toBe(true);
    expect(repo.find(chat.id)).toMatchObject({ title: '整理した題名', titleSource: 'generated' });
    expect(repo.nameByTitle(chat.id, '遅い題名')).toBe(false);
    expect(repo.find(chat.id)).toMatchObject({ title: '整理した題名', titleSource: 'generated' });
  });

  it('keeps a name a person gave, and clears the source when the name is cleared', () => {
    const database = opened();
    const repo = new SqliteSessionRepository(database);
    const chat = repo.create(newSession('b'));
    repo.update(chat.id, { title: '私の名前', model: null, effort: null, permissionMode: 'default' });
    expect(repo.find(chat.id)).toMatchObject({ title: '私の名前', titleSource: 'user' });
    expect(repo.nameByTitle(chat.id, '別の名前')).toBe(false);
    repo.nameIfUnnamed(chat.id, '最初の発言');
    expect(repo.find(chat.id)).toMatchObject({ title: '私の名前', titleSource: 'user' });

    repo.update(chat.id, { title: null, model: null, effort: null, permissionMode: 'default' });
    expect(repo.find(chat.id)).toMatchObject({ title: null, titleSource: null });
  });
});
