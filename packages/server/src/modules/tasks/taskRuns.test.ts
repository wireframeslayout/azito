import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../shared/db/Database';
import { seedHardCases } from '../../shared/db/testing/hardCaseFixtures';
import { parseTaskTokenHeader } from '../../shared/auth/taskTokenFormat';
import type { RunRef } from '../runs/Run';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import type { Task } from './Task';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

const newRepo = (): { repo: SqliteTaskRepository; tokens: SqliteTaskTokenRepository } => {
  const tokens = new SqliteTaskTokenRepository(db);
  return { repo: new SqliteTaskRepository(db, tokens), tokens };
};

describe('the task a generation shows', () => {
  it('is the same for every task before and after its state moved to a run', () => {
    seedHardCases(db);
    applyMigrations(db, {});
    const { repo } = newRepo();
    // The old columns are untouched by the migration: reading them is reading the previous generation's answer.
    const fromTaskRows = repo as unknown as { toEntity(row: unknown): Task };
    const before = db.prepare('SELECT * FROM tasks ORDER BY id').all().map((row) => fromTaskRows.toEntity(row));
    const after = repo.findAll().sort((a, b) => a.id - b.id);
    // A task with a run that has started shows it; a task with no run has not started one. Every run made before this version is legacy.
    const started = new Set(
      (db.prepare('SELECT task_id FROM runs WHERE started_at IS NOT NULL').all() as Array<{ task_id: number }>).map((row) => row.task_id),
    );
    expect(after).toEqual(before.map((task) => ({ ...task, runEngine: 'legacy', runStarted: started.has(task.id) })));
  });
});

describe('the runs of one task', () => {
  let repo: SqliteTaskRepository;
  let tokens: SqliteTaskTokenRepository;
  let taskId: number;

  const placement = { unitId: null, serverName: null };
  const start = (): RunRef => repo.startRun(taskId, placement);
  const runRows = (): Array<Record<string, unknown>> => db.prepare('SELECT * FROM runs WHERE task_id = ? ORDER BY number').all(taskId) as Array<Record<string, unknown>>;
  const discarded = (): Array<{ run_id: number; write: string }> => db.prepare('SELECT run_id, write FROM run_discarded_writes ORDER BY id').all() as Array<{ run_id: number; write: string }>;

  beforeEach(() => {
    applyMigrations(db, {});
    ({ repo, tokens } = newRepo());
    db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
    taskId = repo.create({ projectId: 1, title: 't', createdByKind: 'operator' } as Parameters<SqliteTaskRepository['create']>[0]);
  });

  it('has no run until something is written about one, and a written one has not started', () => {
    expect(repo.findById(taskId)).toMatchObject({ status: 'open', selfReviewCount: 0, prUrl: null });
    expect(runRows()).toEqual([]);
    repo.updateRun(repo.currentRun(taskId), { prUrl: 'linked' });
    expect(runRows()).toMatchObject([{ number: 1, started_at: null }]);
    expect(start()).toEqual({ taskId, runId: runRows()[0].id });
    expect(runRows()).toHaveLength(1);
  });

  // #803: the count was never stored, so a restart forgot how many reviews had been used up.
  it('keeps how many self-reviews a run has used, over a restart of the hub and not into the next run', () => {
    const first = start();
    repo.updateRun(first, { selfReviewCount: 2 });
    expect(newRepo().repo.findById(taskId)).toMatchObject({ selfReviewCount: 2 });
    repo.updateStatus(first, 'failed');
    const second = start();
    expect(repo.findById(taskId)).toMatchObject({ selfReviewCount: 0 });
    expect(runRows().map((row) => row.self_review_count)).toEqual([2, 0]);
    // Nor into a run that was prepared, showing what was before, and then started.
    repo.updateRun(second, { selfReviewCount: 1 });
    repo.updateStatus(second, 'review');
    const third = repo.prepareRun(taskId);
    expect(repo.startRun(taskId, placement)).toEqual(third);
    expect(repo.findById(taskId)).toMatchObject({ selfReviewCount: 0 });
  });

  it('makes no run for a new task that is given a count', () => {
    const made = repo.create({ projectId: 1, title: 'u', createdByKind: 'operator', selfReviewCount: 0 } as Parameters<SqliteTaskRepository['create']>[0]);
    expect(db.prepare('SELECT count(*) AS n FROM runs WHERE task_id = ?').get(made)).toEqual({ n: 0 });
  });

  it('starts a new run from what the previous one showed, and says that it was inherited', () => {
    const first = start();
    repo.updateRun(first, { planMarkdown: 'plan', prUrl: 'pr-1', pendingQuestions: '[1]' });
    repo.updateStatus(first, 'review');
    const second = start();
    expect(second.runId).not.toBe(first.runId);
    expect(repo.findById(taskId)).toMatchObject({ status: 'review', planMarkdown: 'plan', prUrl: 'pr-1', pendingQuestions: null });
    const inherited = db.prepare("SELECT content FROM run_snapshots WHERE run_id = ? AND kind = 'inherited'").get(second.runId) as { content: string };
    expect(JSON.parse(inherited.content)).toMatchObject({ fromRunId: first.runId, values: { plan_markdown: 'plan' } });
    expect(runRows()[0]).toMatchObject({ status: 'review', end_reason: null });
    expect(runRows()[0].ended_at).not.toBeNull();
  });

  it('keeps showing what was there while the next run waits, and drops the progress and the questions when it starts', () => {
    const first = start();
    repo.updateCurrentPhase(first, 'pushing');
    repo.updateRun(first, { pendingQuestions: '[1]' });
    repo.updateStatus(first, 'review');
    repo.prepareRun(taskId);
    expect(repo.findById(taskId)).toMatchObject({ currentPhase: 'pushing', pendingQuestions: '[1]' });
    start();
    expect(repo.findById(taskId)).toMatchObject({ currentPhase: null, pendingQuestions: null });
  });

  it('closes a run that was still working as superseded', () => {
    const first = start();
    repo.updateStatus(first, 'running');
    start();
    expect(runRows()[0]).toMatchObject({ status: 'failed', end_reason: 'superseded' });
  });

  it('drops a status that arrives late from a previous run, records it, and keeps its results on that run', () => {
    const first = start();
    repo.updateStatus(first, 'review');
    const second = start();
    repo.updateStatus(second, 'running');

    repo.updateStatus(first, 'failed');
    repo.updateCurrentPhase(first, 'testing');
    expect(repo.recordExecutionGateBlock(first, { pendingOperation: 'resume', priorStatus: 'review', manifestHash: 'h' })).toBe(false);
    repo.updateRun(first, { status: 'archived', prUrl: 'late-pr', changedFiles: 'late' });

    expect(repo.findById(taskId)).toMatchObject({ status: 'running', currentPhase: null, prUrl: null, changedFiles: null });
    expect(repo.findByRun(first)).toMatchObject({ status: 'review', prUrl: 'late-pr', changedFiles: 'late' });
    expect(discarded()).toEqual([
      { run_id: first.runId, write: 'status failed' },
      { run_id: first.runId, write: 'currentPhase' },
      { run_id: first.runId, write: 'recordExecutionGateBlock' },
      { run_id: first.runId, write: 'status archived' },
    ]);
  });

  it('does not revoke the current tokens or touch the task for a closed run', () => {
    const first = start();
    start();
    const { token } = tokens.issue(taskId, 1);
    db.prepare("UPDATE tasks SET updated_at = '2000-01-01 00:00:00' WHERE id = ?").run(taskId);

    repo.updateStatus(first, 'done');
    repo.touch(first);

    expect(tokens.verify(taskId, parseTaskTokenHeader(`Bearer ${token}`)!.secret)).toBe(true);
    expect(repo.findById(taskId)?.updatedAt).toBe('2000-01-01 00:00:00');
  });

  it('gives the run a retry reopened an end when the next one takes its place', () => {
    const first = start();
    repo.updateStatus(first, 'failed');
    repo.updateStatus(first, 'open');
    start();
    expect(runRows()[0]).toMatchObject({ status: 'open', end_reason: null });
    expect(runRows()[0].ended_at).not.toBeNull();
  });

  it('keeps an approval for the next run', () => {
    const first = start();
    repo.updateRun(first, { executionApprovedFingerprintHash: 'approved' });
    repo.updateStatus(first, 'review');
    start();
    expect(repo.findById(taskId)?.executionApprovedFingerprintHash).toBe('approved');
  });

  it('prepares one waiting run for a finished task and starts that one', () => {
    const first = start();
    repo.updateStatus(first, 'review');
    const prepared = repo.prepareRun(taskId);
    expect(repo.prepareRun(taskId)).toEqual(prepared);
    expect(start()).toEqual(prepared);
    expect(runRows()).toHaveLength(2);
  });
});
