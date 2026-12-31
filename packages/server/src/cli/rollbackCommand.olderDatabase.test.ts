import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initSecretBox, seal } from '../shared/crypto/SecretBox';
import { applyMigrations } from '../shared/db/Database';
import { CURRENT_GENERATION, generationDbPath } from '../shared/db/generation/generations';
import type { DataPaths } from '../shared/dataDir';
import { resolveCurrentHostEnv } from '../shared/os/hostEnv';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { activeWork, stopIdleRunners } from './rollbackCommand';

/** The first migration v0.14.0-rc.6 does not have. */
const AFTER_RC6 = 100;

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-rollback-rc6-'));
  // No daemon is there: the resident one is never asked.
  vi.stubEnv('MISAO_SOCKET', process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(dir)}` : path.join(dir, 'none.sock'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** `azito rollback` when the upgraded hub has never started: the database is as the earlier version left it. */
it('checks and stops everything it looks at in a database v0.14.0-rc.6 left', { timeout: 60_000 }, async () => {
  const host = { ...resolveCurrentHostEnv(), homeDir: dir };
  const guard = createSecretFileGuard(host.platform, process.env);
  const paths = { dir, db: path.join(dir, 'data.db'), masterKey: path.join(dir, 'master.key') } as DataPaths;
  initSecretBox(paths.masterKey, guard);
  const db = new Database(generationDbPath(paths.db, CURRENT_GENERATION));
  applyMigrations(db, {}, AFTER_RC6);
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  db.prepare("INSERT INTO servers (name, type, host, agent_port, agent_token) VALUES ('away', 'agent', '127.0.0.1', 1, ?)").run(seal('token'));
  db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'left running')").run();
  db.prepare("INSERT INTO runs (task_id, number, status) VALUES (1, 1, 'running')").run();
  const session = (server: string, id: string) => Number(db.prepare(`
    INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, runner_instance)
    VALUES (1, ?, 'claude', ?, '/w', 'default', 1)
  `).run(server, id).lastInsertRowid);
  const here = session('local', 'a');
  session('away', 'b');
  db.prepare("INSERT INTO session_commands (id, session_id, generation, kind, state) VALUES ('c', ?, 1, 'send', 'received')").run(here);
  db.prepare("INSERT INTO session_turns (session_id, command_id, state) VALUES (?, 'c', 'running')").run(here);
  fs.mkdirSync(path.join(dir, 'sessions', `g${CURRENT_GENERATION}-${here}`, '1'), { recursive: true });
  const window = (server: string, target: string) => Number(db.prepare(`
    INSERT INTO windows (owner_type, project_id, server_name, tmux_target, mux_ref, window_type)
    VALUES ('project', 1, ?, ?, ?, 'agent')
  `).run(server, target, JSON.stringify({ kind: 'misao', workspace: 'w', window: `w_01J8ZK3M5N7P9Q2R4S6T8V0WX${target.at(-1)}` })).lastInsertRowid);
  const local = window('local', 'w:1');
  window('away', 'w:2');
  db.close();

  const accepted = new Set(['away']);
  expect(await activeWork(paths, host, guard, accepted)).toEqual([
    'task 1 "left running" is running: choose "Stop operation" from the menu of its window',
    `server local, window W-${local} (local:w:1): could not be checked (its mux cannot be reached).`
      + ' To go on without checking server local: --accept-unreachable local',
    `conversation ${here} has a message that has not ended: stop it in the chat`,
  ]);
  await stopIdleRunners(paths, host, guard, accepted);
});
