// What the SessionStart hooks leave for moving a window's conversation into a chat: the latest of each pane, and nothing
// of a `claude` another one started.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../shared/db/Database';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { HookHub, type HookedPane } from '../sessions/testing/cliHooks';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';

let dir: string;
let db: ReturnType<typeof openDatabase>;
let hub: HookHub;
let windowId: number;

const pane = (paneHandle: string): HookedPane => ({ mux: 'tmux', serverName: 'local', sessionName: 'work', windowName: 'w', paneHandle });
const reports = () => new SqliteWindowRepository(db).findClaudeReports(windowId)
  .map(({ pane: handle, sessionId }) => [handle, sessionId]).sort();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-reports-'));
  const env = resolveCurrentHostEnv();
  db = openDatabase(path.join(dir, 'data.db'), { secretFileGuard: createSecretFileGuard(env.platform, process.env) });
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  windowId = new SqliteWindowRepository(db).add({
    ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 'work:w', label: null, isPrimary: false,
    windowType: 'agent', workerType: 'claude', workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: null,
    paneLayout: null, sleeping: false,
  });
  hub = new HookHub(db);
  for (const [handle, ordinal] of [['%1', 1], ['%2', 2]] as const) {
    hub.panes.set(handle, { windowId, tmuxTarget: 'work:w', ordinal } as never);
  }
});
afterEach(() => {
  hub.stop();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ONE = '11111111-1111-4111-8111-111111111111';
const TWO = '22222222-2222-4222-8222-222222222222';
const start = (handle: string, sessionId: string, over: { at?: number; nested?: boolean; claudePid?: number } = {}) => (
  hub.sessionStart(pane(handle), { sessionId, configDir: '/c', ...over })
);

describe('what a window\'s hooks said of its claude', () => {
  it('keeps the newer one when an older one arrives late', async () => {
    await start('%1', TWO, { at: 2_000 });
    await start('%1', ONE, { at: 1_000 });

    expect(reports()).toEqual([['%1', TWO]]);
  });

  it('keeps a second pane\'s apart from the first\'s', async () => {
    await start('%1', ONE);
    await start('%2', TWO);

    expect(reports()).toEqual([['%1', ONE], ['%2', TWO]]);
  });

  const processes = () => new SqliteWindowRepository(db).findClaudeReports(windowId).map(({ claude }) => claude);

  it('keeps when a process was first heard of through its later reports', async () => {
    await start('%1', ONE, { at: 1_000, claudePid: 41 });
    await start('%1', TWO, { at: 5_000, claudePid: 41 });
    await expect.poll(processes).toEqual([{ pid: 41, firstAtMs: 1_000 }]);

    await start('%1', ONE, { at: 9_000, claudePid: 42 });
    await expect.poll(processes).toEqual([{ pid: 42, firstAtMs: 9_000 }]);
  });

  it('keeps the time of a report that named no process when the harness is updated while claude runs', async () => {
    await start('%1', ONE, { at: 1_000 });
    await start('%1', ONE, { at: 60_000, claudePid: 41 });
    await expect.poll(processes).toEqual([{ pid: 41, firstAtMs: 1_000 }]);

    await start('%1', ONE, { at: 90_000, claudePid: 41 });
    await expect.poll(processes).toEqual([{ pid: 41, firstAtMs: 1_000 }]);
  });

  // A hub on the same machine drops a late hook before it gets here; one for an agent server does not.
  it('keeps the first time of a process whose earlier report arrives late', () => {
    const record = (sessionId: string, atMs: number) => new SqliteWindowRepository(db).recordClaudeReport(windowId, { pane: '%1', sessionId, configDir: '/c', atMs, pid: 41 });
    record(TWO, 5_000);
    record(ONE, 1_000);

    expect(processes()).toEqual([{ pid: 41, firstAtMs: 1_000 }]);
    expect(reports()).toEqual([['%1', TWO]]);
  });

  it('names no process for a harness that sends none', async () => {
    await start('%1', ONE);

    await expect.poll(processes).toEqual([undefined]);
  });

  it('keeps nothing of a claude started by another one', async () => {
    await start('%1', ONE);
    await start('%1', TWO, { nested: true });

    expect(reports()).toEqual([['%1', ONE]]);
  });
});
