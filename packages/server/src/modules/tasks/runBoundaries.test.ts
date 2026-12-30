import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../shared/db/Database';
import type { RunRef } from '../runs/Run';
import { SqliteSupervisorLaunchRepository } from '../supervisors/SupervisorLaunchRepository';
import { SqliteBrowserGroupRepository } from '../browser/SqliteBrowserGroupRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';

// Where one run ends and the next begins, against the real repositories (#787 second review).

let db: Database.Database;
let repo: SqliteTaskRepository;
let taskId: number;

const start = (): RunRef => repo.startRun(taskId, { unitId: null, serverName: null });
const runCount = (): number => (db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }).n;
const block = (run: RunRef): boolean => repo.recordExecutionGateBlock(run, { pendingOperation: 'execute', priorStatus: 'review', manifestHash: 'h' });

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  taskId = repo.create({ projectId: 1, title: 't', createdByKind: 'operator', inputTrust: 'untrusted' } as Parameters<SqliteTaskRepository['create']>[0]);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('a supervisor launch names the run that launched it', () => {
  const launch = (launches: SqliteSupervisorLaunchRepository, run: RunRef) => launches.create({ serverName: 'local', target: 'ws:t', taskId, unitId: null, runId: run.runId });

  it('keeps the run it was given, also when a later one waits for approval', () => {
    const launches = new SqliteSupervisorLaunchRepository(db);
    const first = start();
    launch(launches, first);
    expect(launches.findActiveByTarget('local', 'ws:t')?.runId).toBe(first.runId);
  });

  it('is refused for a run that another has replaced, and leaves the launch that is there', () => {
    const launches = new SqliteSupervisorLaunchRepository(db);
    const first = start();
    repo.updateStatus(first, 'review');
    const second = start();
    launch(launches, second);

    expect(() => launch(launches, first)).toThrow(/replaced/);
    expect(launches.findActiveByTarget('local', 'ws:t')).toMatchObject({ runId: second.runId, status: 'pending' });
  });
});

describe('going on with a task after an execution of it was refused', () => {
  it("continues the run whose worker is there, and withdraws the successor that never started", () => {
    const first = start();
    repo.updateStatus(first, 'review');
    const waiting = repo.prepareRun(taskId);
    block(waiting);
    repo.consumePendingApproval(waiting, { approvalRound: repo.approvalRound(waiting), status: 'failed' }); // denied

    expect(repo.continueRun(taskId)).toEqual(first);
    expect(runCount()).toBe(1);
    expect(repo.findById(taskId)?.status).toBe('review');
  });

  it.each([
    ['a log line', (runId: number) => db.prepare("INSERT INTO execution_log (task_id, unit_id, type, content, run_id) VALUES (?, 1, 'command', '{}', ?)").run(taskId, runId)],
    ['a snapshot', (runId: number) => repo.recordSnapshot({ taskId, runId }, { fingerprint: 'f', content: '{}' })],
    ['an approval', (runId: number) => db.prepare('UPDATE runs SET execution_approved_fingerprint_hash = ? WHERE id = ?').run('approved', runId)],
  ])('closes a successor that holds %s as withdrawn instead of deleting it', (_what, leave) => {
    db.prepare("INSERT INTO units (id, name) VALUES (1, 'u')").run();
    const first = start();
    repo.updateStatus(first, 'review');
    const waiting = repo.prepareRun(taskId);
    leave(waiting.runId);

    expect(repo.continueRun(taskId)).toEqual(first);

    expect(db.prepare('SELECT end_reason, ended_at IS NOT NULL AS ended FROM runs WHERE id = ?').get(waiting.runId)).toEqual({ end_reason: 'withdrawn', ended: 1 });
    // The task shows the run that goes on, nothing is written to the withdrawn one, and the next has a number of its own.
    expect(repo.findById(taskId)?.status).toBe('review');
    expect(repo.currentRun(taskId)).toEqual(first);
    expect(repo.isReplaced(waiting)).toBe(true);
    expect(repo.isReplaced(first)).toBe(false);
    const next = start();
    expect(next.runId).not.toBe(waiting.runId);
    expect(db.prepare('SELECT number FROM runs WHERE task_id = ? ORDER BY number').all(taskId)).toEqual([{ number: 1 }, { number: 2 }, { number: 3 }]);
  });

  it('goes on with the run whose worker is there while a successor waits for an approval, and keeps that one', () => {
    const first = start();
    repo.updateStatus(first, 'review');
    const waiting = repo.prepareRun(taskId);
    block(waiting);

    expect(repo.continueRun(taskId)).toEqual(first);
    expect(runCount()).toBe(2);
    expect(repo.findById(taskId)?.status).toBe('pending_approval');
    // What that worker reports is still its own, and another block is refused: one is outstanding.
    expect(repo.isReplaced(first)).toBe(false);
    repo.updateRun(first, { prUrl: 'https://example.invalid/1' });
    expect(block(first)).toBe(false);
    expect(() => new SqliteSupervisorLaunchRepository(db).create({ serverName: 'local', target: 'ws:t', taskId, unitId: null, runId: first.runId })).not.toThrow();
  });

  it('is the only run of a task that never started one', () => {
    const only = repo.currentRun(taskId);
    expect(repo.continueRun(taskId)).toEqual(only);
  });

  it('tells a replaced run apart from one an unstarted successor merely follows', () => {
    const first = start();
    repo.updateStatus(first, 'review');
    expect(repo.isReplaced(first)).toBe(false);
    repo.prepareRun(taskId);
    expect(repo.isReplaced(first)).toBe(false);
    start();
    expect(repo.isReplaced(first)).toBe(true);
  });
});

describe('the snapshot of a run', () => {
  it('is a new one when what it holds changed, although the fingerprint did not', () => {
    const run = start();
    const first = repo.recordSnapshot(run, { fingerprint: 'f', content: '{"sourceRef":"a"}' });
    expect(repo.recordSnapshot(run, { fingerprint: 'f', content: '{"sourceRef":"a"}' })).toBe(first);
    expect(repo.recordSnapshot(run, { fingerprint: 'f', content: '{"sourceRef":"b"}' })).not.toBe(first);
  });
});

describe('the run a browser group belongs to', () => {
  it("is the one the caller's token was made for, not the newest", () => {
    const tokens = new SqliteTaskTokenRepository(db);
    const groups = new SqliteBrowserGroupRepository(db);
    const first = start();
    tokens.issueNextGeneration(taskId, 'test');
    repo.updateStatus(first, 'review');
    const caller = groups.callerRun(taskId);
    block(repo.prepareRun(taskId));

    groups.recordOwner('local', 'g1', taskId, caller);

    expect(db.prepare('SELECT run_id FROM browser_groups').get()).toEqual({ run_id: first.runId });
  });
});

describe('renaming the primary window of a task after a successor was withdrawn', () => {
  it("renames it on the run that goes on, not on the withdrawn one", () => {
    const windows = new SqliteWindowRepository(db);
    const first = start();
    repo.updateRun(first, { tmuxWindow: 'old' });
    repo.updateStatus(first, 'review');
    const waiting = repo.prepareRun(taskId);
    repo.recordSnapshot(waiting, { fingerprint: 'f', content: '{}' });
    repo.continueRun(taskId);
    const id = windows.add({
      ownerType: 'task', projectId: null, taskId, serverName: 'local', tmuxTarget: 'azito:old', label: 'old', isPrimary: true,
      windowType: 'agent', workerType: 'claude', workerModel: null, agentSessionId: null, launchCommand: null,
      workingDirectory: null, paneLayout: null, sleeping: false,
    });

    windows.update(id, { tmuxTarget: 'azito:renamed', labelSource: 'user' });

    expect(repo.findById(taskId)?.tmuxWindow).toBe('renamed');
    expect(db.prepare('SELECT tmux_window FROM runs WHERE id = ?').get(waiting.runId)).toEqual({ tmux_window: 'old' });
  });
});
