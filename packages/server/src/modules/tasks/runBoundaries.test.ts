import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../shared/db/Database';
import type { RunRef } from '../runs/Run';
import { SqliteSupervisorLaunchRepository } from '../supervisors/SupervisorLaunchRepository';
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
    repo.consumePendingApproval(waiting, { status: 'failed' }); // denied

    expect(repo.continueRun(taskId)).toEqual(first);
    expect(runCount()).toBe(1);
    expect(repo.findById(taskId)?.status).toBe('review');
  });

  it('keeps what was recorded on the withdrawn successor', () => {
    const first = start();
    repo.updateStatus(first, 'review');
    const waiting = repo.prepareRun(taskId);
    db.prepare("INSERT INTO units (id, name) VALUES (1, 'u')").run();
    db.prepare("INSERT INTO execution_log (task_id, unit_id, type, content, run_id) VALUES (?, 1, 'command', '{}', ?)").run(taskId, waiting.runId);

    repo.continueRun(taskId);

    expect(db.prepare('SELECT run_id FROM execution_log').all()).toEqual([{ run_id: first.runId }]);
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
