import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { SecretFileGuard } from '../os/secretFileGuardTypes';
import { SqliteSessionRepository } from '../../modules/sessions/SqliteSessionRepository';
import { openDatabase, type SqliteDatabase } from './Database';

const guard = { prepareFile: () => {}, repairFile: () => {} } as unknown as SecretFileGuard;
let dir: string;
let db: SqliteDatabase;

const open = (): SqliteDatabase => openDatabase(path.join(dir, 'data.db'), { secretFileGuard: guard });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-older-rows-'));
  db = open();
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The row v0.14.0-rc.6 writes: it does not know `number`, nor `session_windows`. */
function addAsOlder(harnessSessionId: string, windowId: number | null): number {
  return Number(db.prepare(`
    INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, window_id)
    VALUES (1, 'local', 'claude', ?, '/w', 'default', ?)
  `).run(harnessSessionId, windowId).lastInsertRowid);
}

it('numbers the chats an older version made after a rollback, so that the list can be read again', () => {
  const newChat = { taskId: null, projectId: 1, serverName: 'local', harness: 'claude', cwd: '/w', configDir: null, model: null, effort: null, permissionMode: 'default' as const };
  const kept = new SqliteSessionRepository(db).create({ ...newChat, harnessSessionId: 'kept' });
  const windowId = Number(db.prepare("INSERT INTO windows (owner_type, project_id, server_name, tmux_target) VALUES ('project', 1, 'local', 'w:1')").run().lastInsertRowid);
  const first = addAsOlder('a', windowId);
  const second = addAsOlder('b', null);
  expect(() => new SqliteSessionRepository(db).list({ archived: false })).toThrow('has no number');

  db.close();
  db = open();

  const sessions = new SqliteSessionRepository(db);
  expect(sessions.list({ archived: false }).map(({ id, number }) => [id, number]).sort()).toEqual([
    [kept.id, kept.number], [first, windowId + 1], [second, windowId + 2],
  ]);
  expect(sessions.windowsOf(first)).toEqual([windowId]);
  expect(sessions.create({ ...newChat, harnessSessionId: 'next' }).number).toBe(windowId + 3);

  db.close();
  db = open();
  expect(new SqliteSessionRepository(db).find(first)?.number).toBe(windowId + 1);
});
