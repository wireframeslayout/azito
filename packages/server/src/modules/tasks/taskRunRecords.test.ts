import Database from 'better-sqlite3';
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../shared/db/Database';
import { SqliteBrowserGroupRepository } from '../browser/SqliteBrowserGroupRepository';
import type { RunRef } from '../runs/Run';
import { SqliteSupervisorLaunchRepository } from '../supervisors/SupervisorLaunchRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { appendLogAndEmit } from './execution/AppendLog';
import { SqliteExecutionLogRepository } from './SqliteExecutionLogRepository';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';

// Every record of a run says which run it was; a record that arrives late stays with its own.

let db: Database.Database;
let repo: SqliteTaskRepository;
let taskId: number;

const start = (): RunRef => repo.startRun(taskId, { unitId: null, serverName: null });
const runIdsOf = (table: string): unknown[] => (db.prepare(`SELECT run_id FROM ${table} ORDER BY rowid`).all() as Array<{ run_id: number }>).map((r) => r.run_id);

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (1, 'u')").run();
  repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  taskId = repo.create({ projectId: 1, title: 't', createdByKind: 'operator' } as Parameters<SqliteTaskRepository['create']>[0]);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('records of a run', () => {
  it('keeps a late log line on the earlier run and announces no status for it', () => {
    const logs = new SqliteExecutionLogRepository(db);
    const events = new EventEmitter();
    const heard: string[] = [];
    events.on('log', (entry: { type: string }) => heard.push(entry.type));
    const first = start();
    repo.updateStatus(first, 'review');
    const second = start();

    appendLogAndEmit(logs, events, first, 1, 'status_change', { status: 'failed' });
    appendLogAndEmit(logs, events, first, 1, 'command', { type: 'late' });
    appendLogAndEmit(logs, events, second, 1, 'status_change', { status: 'started' });

    expect(heard).toEqual(['command', 'status_change']);
    expect(logs.findByRun(first).map((l) => l.type)).toEqual(['status_change', 'command']);
    expect(logs.findByRun(second).map((l) => l.type)).toEqual(['status_change']);
    expect(logs.findByTask(taskId)).toHaveLength(3);
  });

  it('files windows, tokens, supervisor launches and browser groups under the run they were made for', () => {
    const windows = new SqliteWindowRepository(db);
    const tokens = new SqliteTaskTokenRepository(db);
    const launches = new SqliteSupervisorLaunchRepository(db);
    const groups = new SqliteBrowserGroupRepository(db);
    const make = (target: string): number => {
      tokens.issueNextGeneration(taskId, 'test');
      launches.create({ serverName: 'local', target, taskId, unitId: null, runId: repo.currentRun(taskId).runId });
      groups.recordOwner('local', target, taskId, groups.callerRun(taskId));
      return windows.add({
        ownerType: 'task', projectId: null, taskId, serverName: 'local', tmuxTarget: target, label: target, isPrimary: true,
        windowType: 'agent', workerType: 'claude', workerModel: null, agentSessionId: null, launchCommand: null,
        workingDirectory: null, paneLayout: null, sleeping: false,
      });
    };
    const first = start();
    repo.updateRun(first, { agentSessionId: 'first-session' });
    const oldWindow = make('ws:one');
    repo.updateStatus(first, 'review');
    const second = start();
    repo.updateRun(second, { agentSessionId: 'second-session' });
    const newWindow = make('ws:two');

    for (const table of ['windows', 'task_tokens', 'supervisor_launches', 'browser_groups']) {
      expect(runIdsOf(table), table).toEqual([first.runId, second.runId]);
    }
    // A conversation filled in from the task is the window's run's, never a later one's.
    expect(repo.findForWindow(oldWindow)?.agentSessionId).toBe('first-session');
    expect(repo.findForWindow(newWindow)?.agentSessionId).toBe('second-session');
    expect(launches.findActiveByTarget('local', 'ws:one')?.runId).toBe(first.runId);
  });
});
