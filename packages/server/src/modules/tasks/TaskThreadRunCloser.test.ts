import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { OPERATOR_PRINCIPAL } from '../../shared/auth/Principal';
import { ThreadError } from '../threads/Thread';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';
import type { TaskCleanupService } from './TaskCleanupService';
import type { TaskThreadRunCloserDeps } from './TaskThreadRunCloser';
import { TaskThreadRunCloser } from './TaskThreadRunCloser';
import type { Task, ThreadTask } from './Task';

let db: SqliteDatabase;
let taskRepo: SqliteTaskRepository;
let tokens: SqliteTaskTokenRepository;

function addRow(projectId: number | null, title = 't'): number {
  const made = db.prepare('INSERT INTO tasks (project_id, title) VALUES (?, ?)').run(projectId, title);
  return Number(made.lastInsertRowid);
}

function archiveColumns(id: number): { archived_at: string | null; archived_with_parent: number } {
  return db.prepare('SELECT archived_at, archived_with_parent FROM tasks WHERE id = ?').get(id) as {
    archived_at: string | null;
    archived_with_parent: number;
  };
}

function makeCloser(overrides: Partial<TaskThreadRunCloserDeps> = {}) {
  const cleanup = {
    assertWindowCloseable: vi.fn(),
    closeWindow: vi.fn(async () => {}),
    cleanup: vi.fn(async () => {}),
  } as unknown as TaskCleanupService;
  const windowRepo = { findByTask: vi.fn(() => [{ id: 50 }, { id: 51 }]), remove: vi.fn() };
  const auditLog = { record: vi.fn() };
  const logRepo = { append: vi.fn(() => true), findByTask: vi.fn(() => []), findByRun: vi.fn(() => []), findByUnit: vi.fn(() => []) };
  const projectRepo = { findById: vi.fn(() => ({ id: 1, defaultUnitId: 7 })) };
  const executeTaskUseCase = { stopByTaskId: vi.fn(() => false), events: new EventEmitter() };
  const deps = {
    taskRepo,
    taskCleanupService: cleanup,
    executeTaskUseCase,
    windowRepo,
    projectRepo,
    logRepo,
    auditLog,
    log: { warn: vi.fn() },
    stopStepsRun: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as TaskThreadRunCloserDeps;
  return { closer: new TaskThreadRunCloser(deps), cleanup, windowRepo, auditLog, logRepo, projectRepo, executeTaskUseCase, deps };
}

beforeEach(() => {
  db = openDatabase(':memory:');
  tokens = new SqliteTaskTokenRepository(db);
  taskRepo = new SqliteTaskRepository(db, tokens);
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')").run();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('TaskThreadRunCloser', () => {
  it.each(['chat', 'thread'])('gives no run to a thread of origin %s that never ran', async (origin) => {
    const id = addRow(1);
    db.prepare('UPDATE tasks SET thread_origin = ? WHERE id = ?').run(origin, id);
    const { closer, cleanup } = makeCloser();

    await closer.close(id, OPERATOR_PRINCIPAL);

    expect(db.prepare('SELECT COUNT(*) FROM runs').pluck().get()).toBe(0);
    expect(cleanup.cleanup).not.toHaveBeenCalled();
  });

  it('archives a project task in order: stop, close window, clean up, remove windows, archived; revokes tokens', async () => {
    const id = addRow(1);
    const run = taskRepo.currentRun(id);
    const { token } = tokens.issue(id, 1);
    const { closer, cleanup, windowRepo, executeTaskUseCase } = makeCloser();

    await closer.close(id, OPERATOR_PRINCIPAL);

    const order = (fn: unknown): number => (fn as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(order(executeTaskUseCase.stopByTaskId)).toBeLessThan(order(cleanup.closeWindow));
    expect(order(cleanup.closeWindow)).toBeLessThan(order(cleanup.cleanup));
    expect(order(cleanup.cleanup)).toBeLessThan(order(windowRepo.remove));
    expect(windowRepo.remove).toHaveBeenCalledWith(50);
    expect(windowRepo.remove).toHaveBeenCalledWith(51);
    expect(taskRepo.findById(id)?.status).toBe('archived');
    expect(taskRepo.findThreadTask(id)?.status).toBe('archived');
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));
    expect(tokens.verify(id, token.split('.')[3])).toBe(false);
    expect(run.runId).toBeGreaterThan(0);
  });

  it('stops a workflow run of the thread, and nothing for a Unit run or a thread that never ran', async () => {
    const stopStepsRun = vi.fn(async () => undefined);
    const { closer } = makeCloser({ stopStepsRun });
    const never = addRow(1);
    const unit = addRow(1);
    taskRepo.startRun(unit, { unitId: null, serverName: null });
    const workflow = addRow(1);
    const run = taskRepo.startRun(workflow, { unitId: null, serverName: null });
    db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);

    for (const id of [never, unit, workflow]) await closer.stopSteps(id);

    expect(stopStepsRun.mock.calls).toEqual([[run]]);
  });

  it('assertCloseable delegates to the cleanup service for a project task and throws its error unchanged', () => {
    const id = addRow(1);
    const { closer, cleanup } = makeCloser();
    const error = new MuxDriverUnavailableError('misao', 'daemon_unreachable');
    (cleanup.assertWindowCloseable as ReturnType<typeof vi.fn>).mockImplementation(() => { throw error; });

    expect(() => closer.assertCloseable(id)).toThrow(error);
    expect(cleanup.assertWindowCloseable).toHaveBeenCalledWith(expect.objectContaining({ id, projectId: 1 }));
  });

  it('is idempotent for a task that is already archived', async () => {
    const id = addRow(1);
    taskRepo.updateStatus(taskRepo.currentRun(id), 'archived');
    const { closer, executeTaskUseCase } = makeCloser();

    await closer.close(id, OPERATOR_PRINCIPAL);

    expect(executeTaskUseCase.stopByTaskId).not.toHaveBeenCalled();
  });

  it('denies a pending approval as archived, logs and audits it', async () => {
    const id = addRow(1);
    const run = taskRepo.currentRun(id);
    taskRepo.updateStatus(run, 'review');
    expect(taskRepo.recordExecutionGateBlock(run, { pendingOperation: 'execute', priorStatus: 'review', manifestHash: 'h' })).toBe(true);
    const { closer, auditLog, logRepo, executeTaskUseCase } = makeCloser();

    await closer.close(id, OPERATOR_PRINCIPAL);

    expect(auditLog.record).toHaveBeenCalledWith(expect.objectContaining({
      event: 'execution.denied', detail: expect.objectContaining({ taskId: id, operation: 'execute', targetStatus: 'archived' }),
    }));
    expect(logRepo.append).toHaveBeenCalledWith(run, 7, 'status_change', { status: 'archived', reason: 'execution_denied' });
    expect(taskRepo.findById(id)).toMatchObject({ status: 'archived', pendingOperation: null });
    expect(executeTaskUseCase.stopByTaskId).toHaveBeenCalledWith(id);
  });

  it('emits the archived status_change once, after the archived status is written', async () => {
    const id = addRow(1);
    const run = taskRepo.currentRun(id);
    taskRepo.updateStatus(run, 'review');
    expect(taskRepo.recordExecutionGateBlock(run, { pendingOperation: 'execute', priorStatus: 'review', manifestHash: 'h' })).toBe(true);
    const { closer, logRepo, executeTaskUseCase } = makeCloser();
    const observed: Array<{ status: string | null; archivedAt: string | null }> = [];
    const emitted: unknown[] = [];
    executeTaskUseCase.events.on('log', (entry: { type: string; content: unknown }) => {
      if (entry.type === 'status_change') emitted.push(entry.content);
    });
    const append = vi.fn((...args: unknown[]) => {
      if (args[2] === 'status_change' && (args[0] as { runId?: number }).runId === run.runId) {
        const current = taskRepo.findById(id);
        observed.push({ status: current?.status ?? null, archivedAt: archiveColumns(id).archived_at });
      }
      return true;
    });
    (logRepo.append as ReturnType<typeof vi.fn>).mockImplementation(append);

    await closer.close(id, OPERATOR_PRINCIPAL);

    const statusChanges = (logRepo.append as ReturnType<typeof vi.fn>).mock.calls.filter((call) => call[2] === 'status_change');
    expect(statusChanges).toEqual([[run, 7, 'status_change', { status: 'archived', reason: 'execution_denied' }]]);
    expect(observed).toEqual([{ status: 'archived', archivedAt: expect.any(String) }]);
    expect(emitted).toEqual([{ status: 'archived', reason: 'execution_denied' }]);
  });

  it('records the failed status and reason when cleanup fails after denying the pending approval', async () => {
    const id = addRow(1);
    const run = taskRepo.currentRun(id);
    taskRepo.updateStatus(run, 'review');
    expect(taskRepo.recordExecutionGateBlock(run, { pendingOperation: 'execute', priorStatus: 'review', manifestHash: 'h' })).toBe(true);
    const { closer, cleanup, logRepo, executeTaskUseCase } = makeCloser();
    const emitted: unknown[] = [];
    executeTaskUseCase.events.on('log', (entry: { type: string; content: unknown }) => {
      if (entry.type === 'status_change') emitted.push(entry.content);
    });
    (cleanup.closeWindow as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('daemon gone'));

    await expect(closer.close(id, OPERATOR_PRINCIPAL)).rejects.toThrow('daemon gone');

    expect(taskRepo.findById(id)?.status).toBe('failed');
    expect(archiveColumns(id).archived_at).toBeNull();
    const statusChanges = (logRepo.append as ReturnType<typeof vi.fn>).mock.calls.filter((call) => call[2] === 'status_change');
    expect(statusChanges).toEqual([[run, 7, 'status_change', { status: 'failed', reason: 'execution_denied', message: 'daemon gone' }]]);
    expect(emitted).toEqual([{ status: 'failed', reason: 'execution_denied', message: 'daemon gone' }]);
  });

  it('throws approval_conflict and changes nothing when the pending approval was already consumed', async () => {
    const id = addRow(1);
    const run = taskRepo.currentRun(id);
    taskRepo.updateStatus(run, 'review');
    taskRepo.recordExecutionGateBlock(run, { pendingOperation: 'execute', priorStatus: 'review', manifestHash: 'h' });
    const consume = vi.fn(() => false);
    const fakeTaskRepo = new Proxy(taskRepo, {
      get: (target, property, receiver) => (property === 'consumePendingApproval' ? consume : Reflect.get(target, property, receiver)),
    });
    const { closer, executeTaskUseCase, cleanup } = makeCloser({ taskRepo: fakeTaskRepo as unknown as SqliteTaskRepository });

    await expect(closer.close(id, OPERATOR_PRINCIPAL)).rejects.toMatchObject({ code: 'approval_conflict' } satisfies Partial<ThreadError>);
    expect(executeTaskUseCase.stopByTaskId).not.toHaveBeenCalled();
    expect(cleanup.closeWindow).not.toHaveBeenCalled();
    expect(taskRepo.findById(id)?.status).toBe('pending_approval');
  });

  it('reopen marks the latest run open and clears archived_at and archived_with_parent; no run means no run is created', () => {
    const id = addRow(1);
    taskRepo.updateStatus(taskRepo.currentRun(id), 'archived');
    db.prepare('UPDATE tasks SET archived_with_parent = 1 WHERE id = ?').run(id);
    const count = (): { n: number } => db.prepare('SELECT COUNT(*) AS n FROM runs WHERE task_id = ?').get(id) as { n: number };
    const before = count().n;
    const { closer, cleanup, windowRepo, executeTaskUseCase } = makeCloser();

    closer.reopen(id);
    expect(taskRepo.findById(id)?.status).toBe('open');
    expect(archiveColumns(id)).toEqual({ archived_at: null, archived_with_parent: 0 });
    expect(count().n).toBe(before);
    expect(executeTaskUseCase.stopByTaskId).not.toHaveBeenCalled();
    expect(cleanup.cleanup).not.toHaveBeenCalled();
    expect(windowRepo.remove).not.toHaveBeenCalled();

    const noRun = addRow(1);
    db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(noRun);
    closer.reopen(noRun);
    expect(count().n).toBe(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM runs WHERE task_id = ?').get(noRun)).toEqual({ n: 0 });
  });

  it('handles a cross-project thread with a run by updating the latest run status only, and does nothing for a missing id', async () => {
    const id = addRow(null, 'cross');
    const run = taskRepo.currentRun(id);
    const { token } = tokens.issue(id, 1);
    const { closer, cleanup, windowRepo, executeTaskUseCase } = makeCloser();

    expect(taskRepo.findById(id)).toBeNull();
    expect(taskRepo.findThreadTask(id)).toMatchObject({ id, projectId: null });
    closer.assertCloseable(id);
    await closer.close(id, OPERATOR_PRINCIPAL);

    expect(taskRepo.findThreadTask(id)?.status).toBe('archived');
    expect(archiveColumns(id).archived_at).toEqual(expect.any(String));
    expect(tokens.verify(id, token.split('.')[3])).toBe(false);
    expect(executeTaskUseCase.stopByTaskId).not.toHaveBeenCalled();
    expect(cleanup.closeWindow).not.toHaveBeenCalled();
    expect(cleanup.cleanup).not.toHaveBeenCalled();
    expect(windowRepo.remove).not.toHaveBeenCalled();

    closer.reopen(id);
    expect(taskRepo.findThreadTask(id)?.status).toBe('open');
    expect(archiveColumns(id).archived_at).toBeNull();
    expect(run.runId).toBeGreaterThan(0);

    const noRun = addRow(null, 'cross-no-run');
    await closer.close(noRun, OPERATOR_PRINCIPAL);
    expect(db.prepare('SELECT COUNT(*) AS n FROM runs WHERE task_id = ?').get(noRun)).toEqual({ n: 0 });
    closer.reopen(noRun);
    expect(db.prepare('SELECT COUNT(*) AS n FROM runs WHERE task_id = ?').get(noRun)).toEqual({ n: 0 });

    await expect(closer.close(9999, OPERATOR_PRINCIPAL)).resolves.toBeUndefined();
    closer.reopen(9999);
    closer.assertCloseable(9999);
  });

  it('leaves a run of the other execution system as it is when the thread is reopened', () => {
    const id = addRow(1);
    taskRepo.updateStatus(taskRepo.currentRun(id), 'archived');
    db.prepare("UPDATE runs SET engine = 'steps' WHERE task_id = ?").run(id);
    const { closer } = makeCloser();

    closer.reopen(id);

    expect(taskRepo.findById(id)?.status).toBe('archived');
  });

  it('findThreadTask reads a project-less task without changing findById', () => {
    const id = addRow(null, 'cross');
    expect(taskRepo.findById(id)).toBeNull();
    const row: ThreadTask | null = taskRepo.findThreadTask(id);
    expect(row).toMatchObject({ id, projectId: null, title: 'cross', status: 'open' });
  });

  it('does not leave a Task thread lookup with projectId null for a project task', () => {
    const id = addRow(1, 'p');
    const task: ThreadTask | null = taskRepo.findThreadTask(id);
    expect(task).toMatchObject({ id, projectId: 1 });
    expect((task as unknown as Task).projectId).toBe(1);
  });
});
