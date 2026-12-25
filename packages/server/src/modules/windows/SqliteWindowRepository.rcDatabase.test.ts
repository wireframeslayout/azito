import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, openDatabase } from '../../shared/db/Database';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { SqliteWindowRepository } from './SqliteWindowRepository';
import type { Window } from './Window';

const secretFileGuard = createSecretFileGuard(process.platform, process.env);

/**
 * What migrations 084-088 of the v0.13.0 RC (the development branch `mission/v0.13.0`) did to a database, as that branch wrote them
 * (084 mux_switch_settings, 085 windows rebuilt with `owner_type` 'server' + `role` + `origin_project_id`, 086 window_links,
 * 087 lookout_settings, 088 windows.worker_launch). This branch never runs them; it must still open a database that did.
 */
function applyRcMigrations(db: Database.Database): void {
  db.exec(`CREATE TABLE mux_switch_settings (id INTEGER PRIMARY KEY CHECK (id = 1), mode TEXT NOT NULL DEFAULT 'ask' CHECK (mode IN ('ask', 'misao', 'tmux')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))); INSERT INTO mux_switch_settings (id) VALUES (1);`);
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE windows_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_type TEXT NOT NULL CHECK (owner_type IN ('project', 'task', 'server')),
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    server_name TEXT NOT NULL, tmux_target TEXT NOT NULL, label TEXT,
    is_primary INTEGER NOT NULL DEFAULT 0,
    window_type TEXT NOT NULL DEFAULT 'terminal' CHECK (window_type IN ('terminal', 'agent')),
    worker_type TEXT, worker_model TEXT, agent_session_id TEXT, launch_command TEXT,
    working_directory TEXT, pane_layout TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    sleeping INTEGER NOT NULL DEFAULT 0, mux_ref TEXT,
    label_source TEXT NOT NULL DEFAULT 'auto' CHECK (label_source IN ('auto', 'user')),
    claude_config_dir TEXT, claude_pane_sessions TEXT, claude_config_dir_explicit INTEGER,
    role TEXT CHECK (role IS NULL OR role = 'orchestrator'),
    origin_project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
    CHECK ((owner_type = 'project' AND project_id IS NOT NULL AND task_id IS NULL)
      OR (owner_type = 'task' AND task_id IS NOT NULL)
      OR (owner_type = 'server' AND project_id IS NULL AND task_id IS NULL)),
    CHECK (role IS NULL OR (owner_type = 'server' AND window_type = 'agent'))
  )`);
  const cols = (db.prepare('PRAGMA table_info(windows)').all() as Array<{ name: string }>).map((c) => `"${c.name}"`).join(', ');
  const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'windows' AND sql IS NOT NULL").all() as Array<{ sql: string }>;
  db.exec(`INSERT INTO windows_new (${cols}) SELECT ${cols} FROM windows; DROP TABLE windows; ALTER TABLE windows_new RENAME TO windows`);
  for (const index of indexes) db.exec(index.sql);
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE window_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_window_id INTEGER NOT NULL REFERENCES windows(id) ON DELETE CASCADE,
    target_window_id INTEGER REFERENCES windows(id) ON DELETE CASCADE,
    task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('orchestration', 'operation')),
    source TEXT NOT NULL CHECK (source IN ('auto', 'manual')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_interaction_at TEXT, unlinked_at TEXT,
    CHECK ((target_window_id IS NULL) <> (task_id IS NULL)),
    CHECK (source_window_id IS NOT target_window_id)
  )`);
  db.exec(`CREATE TABLE lookout_settings (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL DEFAULT 0, provider TEXT NOT NULL DEFAULT 'claude', model TEXT NOT NULL DEFAULT 'haiku', updated_at TEXT NOT NULL DEFAULT (datetime('now'))); INSERT INTO lookout_settings (id) VALUES (1);`);
  db.exec('ALTER TABLE windows ADD COLUMN worker_launch TEXT');
  const record = db.prepare('INSERT INTO _migrations (version, description) VALUES (?, ?)');
  for (const version of [84, 85, 86, 87, 88]) record.run(version, 'rc');
}

describe('a database that ran the v0.13.0 RC migrations (084-088)', () => {
  let dir: string;
  let dbPath: string;
  let db: Database.Database;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'azito-rc-db-'));
    dbPath = path.join(dir, 'data.db');
    // The RC ran before runs existed (093): build the file up to there, and let opening it apply the rest.
    const rc = new Database(dbPath);
    rc.pragma('foreign_keys = ON');
    applyMigrations(rc, {}, 93);
    const projectId = Number(rc.prepare("INSERT INTO projects (name, slug) VALUES ('p', 'p')").run().lastInsertRowid);
    rc.prepare("INSERT INTO windows (owner_type, project_id, server_name, tmux_target, label) VALUES ('project', ?, 'local', 's:1', 'proj-win')").run(projectId);
    applyRcMigrations(rc);
    // The orchestrator window of the RC: owned by the server, no project, no task.
    rc.prepare("INSERT INTO windows (owner_type, server_name, tmux_target, label, window_type, worker_type, role, origin_project_id, worker_launch) VALUES ('server', 'local', 's:2', 'orch', 'agent', 'claude', 'orchestrator', ?, '{\"x\":1}')").run(projectId);
    rc.prepare("INSERT INTO window_links (source_window_id, target_window_id, kind, source) VALUES (2, 1, 'orchestration', 'auto')").run();
    rc.close();
    db = openDatabase(dbPath, { secretFileGuard });
  });
  afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  it('opens without failing on the numbers it has applied, and keeps the RC tables and rows', () => {
    const versions = (db.prepare('SELECT version FROM _migrations WHERE version BETWEEN 84 AND 88 ORDER BY version').all() as Array<{ version: number }>).map((r) => r.version);
    expect(versions).toEqual([84, 85, 86, 87, 88]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM window_links').get()).toEqual({ n: 1 });
  });

  it('reads a server-owned window like any other row: it is in findAll / findByServer / findById, and in no project or task list', () => {
    const repo = new SqliteWindowRepository(db);
    const orch = repo.findById(2) as Window;
    expect(orch.ownerType as string).toBe('server');
    expect(orch).toMatchObject({ projectId: null, taskId: null, windowType: 'agent', workerType: 'claude', tmuxTarget: 's:2', label: 'orch' });
    expect(repo.findAll().map((w) => w.id).sort()).toEqual([1, 2]);
    expect(repo.findByServer('local').map((w) => w.id).sort()).toEqual([1, 2]);
    expect(repo.findByProject(1).map((w) => w.id)).toEqual([1]);
    expect(repo.findByTaskIds([1, 2]).size).toBe(0);
  });

  it('still adds and removes windows (the rebuilt table accepts this branch\'s inserts)', () => {
    const repo = new SqliteWindowRepository(db);
    const id = repo.add({
      ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 's:3', label: null, isPrimary: false,
      windowType: 'terminal', workerType: null, workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: null, paneLayout: null, sleeping: false,
    });
    expect(repo.findByProject(1).map((w) => w.id).sort()).toEqual([1, id]);
    repo.remove(id);
    repo.remove(2);
    expect(repo.findById(2)).toBeUndefined();
  });
});
