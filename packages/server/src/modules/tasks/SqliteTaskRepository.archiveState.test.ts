import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';

let db: SqliteDatabase;
let repo: SqliteTaskRepository;
let tokens: SqliteTaskTokenRepository;
let taskId: number;

const archiveColumns = (): { archived_at: string | null; archived_with_parent: number } =>
  db.prepare('SELECT archived_at, archived_with_parent FROM tasks WHERE id = ?').get(taskId) as {
    archived_at: string | null;
    archived_with_parent: number;
  };

const setWithParent = (): void => {
  db.prepare('UPDATE tasks SET archived_with_parent = 1 WHERE id = ?').run(taskId);
};

beforeEach(() => {
  db = openDatabase(':memory:');
  tokens = new SqliteTaskTokenRepository(db);
  repo = new SqliteTaskRepository(db, tokens);
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')").run();
  taskId = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run().lastInsertRowid);
});

afterEach(() => db.close());

describe('SqliteTaskRepository archived_at invariant', () => {
  it('updateRun sets archived_at for the current run, keeps an existing archived_at, clears flag and time on leaving archived, and revokes tokens', () => {
    const run = repo.currentRun(taskId);
    const { token } = tokens.issue(taskId, 1);
    expect(tokens.verify(taskId, token.split('.')[3])).toBe(true);

    repo.updateRun(run, { status: 'archived' });
    expect(archiveColumns().archived_at).toEqual(expect.any(String));
    expect(tokens.verify(taskId, token.split('.')[3])).toBe(false);

    db.prepare("UPDATE tasks SET archived_at = '2025-01-01 00:00:00' WHERE id = ?").run(taskId);
    setWithParent();
    repo.updateRun(run, { status: 'archived' });
    expect(archiveColumns()).toEqual({ archived_at: '2025-01-01 00:00:00', archived_with_parent: 1 });

    repo.updateRun(run, { status: 'open' });
    expect(archiveColumns()).toEqual({ archived_at: null, archived_with_parent: 0 });
  });

  it('updateRun leaves archived_at alone for a replaced run and for writes without a status', () => {
    const first = repo.startRun(taskId, { unitId: null, serverName: null });
    repo.updateStatus(first, 'review');
    const second = repo.startRun(taskId, { unitId: null, serverName: null });
    repo.updateStatus(second, 'archived');
    const archivedAt = archiveColumns().archived_at;
    expect(archivedAt).not.toBeNull();

    repo.updateRun(first, { status: 'open' });
    repo.updateRun(first, { status: 'archived' });
    expect(archiveColumns().archived_at).toBe(archivedAt);

    repo.updateStatus(second, 'open');
    expect(archiveColumns().archived_at).toBeNull();
  });

  it('updateStatus and updateStatusIfWindowMatches follow the rule; a refused window match leaves archived_at and flag alone', () => {
    const run = repo.currentRun(taskId);
    repo.updateRun(run, { tmuxWindow: 'w1' });
    const token = tokens.issue(taskId, 1);

    expect(repo.updateStatusIfWindowMatches(run, 'w1', 'archived', token.id)).toBe(true);
    expect(archiveColumns().archived_at).toEqual(expect.any(String));

    const newer = tokens.issue(taskId, 2);
    setWithParent();
    expect(repo.updateStatusIfWindowMatches(run, 'w1', 'open', token.id)).toBe(false);
    expect(archiveColumns()).toEqual({ archived_at: expect.any(String), archived_with_parent: 1 });

    expect(repo.updateStatusIfWindowMatches(run, 'w1', 'open', newer.id)).toBe(true);
    expect(archiveColumns()).toEqual({ archived_at: null, archived_with_parent: 0 });

    repo.updateStatus(run, 'archived');
    expect(archiveColumns().archived_at).toEqual(expect.any(String));
    repo.updateStatus(run, 'done');
    expect(archiveColumns().archived_at).toBeNull();
  });

  it('recordExecutionGateBlock clears archived_at, and consumePendingApproval sets or clears it according to the denied status', () => {
    const run = repo.currentRun(taskId);
    repo.updateStatus(run, 'archived');
    setWithParent();

    expect(repo.recordExecutionGateBlock(run, { pendingOperation: 'restore', priorStatus: 'archived', manifestHash: 'h1' })).toBe(true);
    expect(repo.findById(taskId)?.status).toBe('pending_approval');
    expect(archiveColumns()).toEqual({ archived_at: null, archived_with_parent: 0 });

    expect(repo.consumePendingApproval(run, { approvalRound: repo.approvalRound(run), status: 'archived' })).toBe(true);
    expect(archiveColumns().archived_at).toEqual(expect.any(String));

    expect(repo.recordExecutionGateBlock(run, { pendingOperation: 'restore', priorStatus: 'archived', manifestHash: 'h2' })).toBe(true);
    expect(archiveColumns().archived_at).toBeNull();

    expect(repo.consumePendingApproval(run, { approvalRound: repo.approvalRound(run), status: 'failed' })).toBe(true);
    expect(repo.findById(taskId)?.status).toBe('failed');
    expect(archiveColumns()).toEqual({ archived_at: null, archived_with_parent: 0 });
  });

  it('updateLatestRunStatus updates an existing latest run, sets or clears the archive columns, revokes tokens, and creates no run', () => {
    expect(repo.updateLatestRunStatus(taskId, 'archived')).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM runs WHERE task_id = ?').get(taskId)).toEqual({ n: 0 });
    expect(archiveColumns().archived_at).toBeNull();

    const run = repo.currentRun(taskId);
    const { token } = tokens.issue(taskId, 1);
    expect(repo.updateLatestRunStatus(taskId, 'archived')).toBe(true);
    expect(repo.findById(taskId)?.status).toBe('archived');
    expect(archiveColumns().archived_at).toEqual(expect.any(String));
    expect(tokens.verify(taskId, token.split('.')[3])).toBe(false);

    setWithParent();
    expect(repo.updateLatestRunStatus(taskId, 'open')).toBe(true);
    expect(repo.findById(taskId)?.status).toBe('open');
    expect(archiveColumns()).toEqual({ archived_at: null, archived_with_parent: 0 });
    expect(db.prepare('SELECT id FROM runs WHERE task_id = ?').all(taskId)).toEqual([{ id: run.runId }]);
  });

  it('a successor run inherits the archived status and leaves archived_at in place until its status leaves archived', () => {
    const first = repo.startRun(taskId, { unitId: null, serverName: null });
    repo.updateStatus(first, 'archived');
    const archivedAt = archiveColumns().archived_at;

    const next = repo.startRun(taskId, { unitId: null, serverName: null });
    expect(next.runId).not.toBe(first.runId);
    expect(repo.findById(taskId)?.status).toBe('archived');
    expect(archiveColumns().archived_at).toBe(archivedAt);

    repo.updateStatus(next, 'open');
    expect(archiveColumns().archived_at).toBeNull();
  });
});
