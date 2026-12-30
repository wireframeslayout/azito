import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDatabase } from '../../shared/db/Database';
import type { SecretFileGuard } from '../../shared/os/secretFileGuardTypes';
import { conversationWork, stopRunners } from './runningConversations';
import { runnersEverywhere } from './runnersEverywhere';
import { SqliteSessionRepository } from './SqliteSessionRepository';

const guard = { prepareFile: () => {}, repairFile: () => {} } as unknown as SecretFileGuard;
let dir: string;

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-rollback-rows-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** `azito rollback` before the upgraded hub ever started: a chat an earlier version made has no number yet. */
it('checks and stops a chat without a number, reading the database only', async () => {
  const file = path.join(dir, 'data.db');
  const writing = openDatabase(file, { secretFileGuard: guard });
  writing.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  const id = Number(writing.prepare(`
    INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, runner_instance)
    VALUES (1, 'local', 'claude', 'a', '/w', 'default', 1)
  `).run().lastInsertRowid);
  writing.close();

  const db = new Database(file, { readonly: true });
  try {
    const sessions = new SqliteSessionRepository(db);
    let running = true;
    const runners = runnersEverywhere({
      // As the hub machine's own directory does: it asks the row for its IDs.
      local: {
        storedSessionIds: async () => [id],
        whatRuns: async (each: number) => (running ? { reason: sessions.conversationIds(each).join() } : null),
        isRunning: async () => running,
        probe: async () => null,
        stop: async () => { running = false; },
      },
      accepted: new Set(),
      sessions,
      serverRepo: { findAll: () => [], findByName: () => ({ name: 'local', type: 'local' }) },
      log: () => {},
    } as unknown as Parameters<typeof runnersEverywhere>[0]);

    expect(await conversationWork(db, runners).find()).toEqual([`conversation ${id}: a`]);
    await stopRunners(db, runners, () => {});
    expect(running).toBe(false);
  } finally {
    db.close();
  }
});
