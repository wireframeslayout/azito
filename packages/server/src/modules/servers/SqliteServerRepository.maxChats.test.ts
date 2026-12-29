import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import type { SqliteDatabase } from '../../shared/db/Database';
import { DEFAULT_MAX_CHATS } from './Server';
import { SqliteServerRepository } from './SqliteServerRepository';

describe('SqliteServerRepository (max_chats)', () => {
  let db: BetterSqlite3.Database;
  let repo: SqliteServerRepository;

  beforeEach(() => {
    db = new BetterSqlite3(':memory:');
    db.exec(`
      CREATE TABLE servers (
        name TEXT PRIMARY KEY, type TEXT NOT NULL, host TEXT, agent_port INTEGER, agent_token TEXT,
        agent_version TEXT, ssh_host TEXT, mux_runtime TEXT NOT NULL DEFAULT 'system', default_mux TEXT NOT NULL DEFAULT 'tmux',
        ssh_host_fingerprint TEXT, host_platform TEXT, host_arch TEXT,
        isolation_intent INTEGER DEFAULT 0, isolation_verified_at TEXT, isolation_report TEXT,
        isolation_cleanup_report TEXT, max_chats INTEGER DEFAULT 8, created_at TEXT DEFAULT (datetime('now'))
      )
    `);
    repo = new SqliteServerRepository(db as unknown as SqliteDatabase);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('defaults to 8 for a new server and keeps it through update()', () => {
    repo.create('t', 'local');
    expect(repo.findByName('t')?.maxChats).toBe(DEFAULT_MAX_CHATS);
    repo.update('t', 'local', '10.0.0.1');
    expect(repo.findByName('t')?.maxChats).toBe(DEFAULT_MAX_CHATS);
  });

  it('stores a number and null (unlimited)', () => {
    repo.create('t', 'local');
    repo.setMaxChats('t', 3);
    expect(repo.findByName('t')?.maxChats).toBe(3);
    repo.setMaxChats('t', null);
    expect(repo.findByName('t')?.maxChats).toBeNull();
  });

  it('reads an invalid stored value as 8 for that server only and names it once in the log', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    db.prepare("INSERT INTO servers (name, type, max_chats) VALUES ('bad', 'agent', 0)").run();
    db.prepare("INSERT INTO servers (name, type, max_chats) VALUES ('good', 'agent', 5)").run();
    expect(repo.findAll().map((s) => [s.name, s.maxChats])).toEqual([['bad', DEFAULT_MAX_CHATS], ['good', 5]]);
    repo.findByName('bad');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('bad');
  });

  it('goes back to 8 when a server is deleted and created again with the same name', () => {
    repo.create('t', 'agent');
    repo.setMaxChats('t', null);
    repo.delete('t');
    repo.create('t', 'agent');
    expect(repo.findByName('t')?.maxChats).toBe(DEFAULT_MAX_CHATS);
  });
});
