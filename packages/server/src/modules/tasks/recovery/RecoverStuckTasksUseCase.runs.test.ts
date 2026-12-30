import { EventEmitter } from 'events';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../../shared/db/Database';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import type { RunRef } from '../../runs/Run';
import { SqliteExecutionLogRepository } from '../SqliteExecutionLogRepository';
import { SqliteTaskRepository } from '../SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../tokens/SqliteTaskTokenRepository';
import { SqliteAgentTurnRepository } from '../turns/SqliteAgentTurnRepository';
import { RecoverStuckTasksUseCase } from './RecoverStuckTasksUseCase';

// Recovery against the real repositories: what an earlier run recorded must not move the current one.

let db: Database.Database;
let taskRepo: SqliteTaskRepository;
let turnRepo: SqliteAgentTurnRepository;
let taskId: number;
const resumeStateMachine = vi.fn().mockResolvedValue(undefined);

const PHASES = [
  { name: 'planning', planApproval: true, pushVerify: false },
  { name: 'implementing', planApproval: false, pushVerify: false },
  { name: 'reviewing', planApproval: false, pushVerify: false },
];

function useCase(): RecoverStuckTasksUseCase {
  const server = { name: 'local', type: 'local' };
  const tmux = {
    resolvePane: vi.fn().mockResolvedValue('%0'), probePane: vi.fn().mockResolvedValue({ alive: true, verified: true }),
    sendKeysToHandle: vi.fn().mockResolvedValue(undefined),
  };
  return new RecoverStuckTasksUseCase(
    taskRepo,
    { findById: () => ({ id: 1, unitType: 'devops', workerExecutionMode: 'http-signal' }) } as never,
    { findByName: () => server } as never,
    { findById: () => ({ id: 1, defaultUnitId: 1 }) } as never,
    { find: () => null, findByProject: () => [{ projectId: 1, serverName: 'local', tmuxSession: 'azito' }] } as never,
    new SqliteExecutionLogRepository(db),
    { resolve: () => ({ ...tmux, kind: 'tmux' }), availabilityFor: () => ({ available: true }), supportedKinds: () => ['tmux'] } as never,
    { events: new EventEmitter(), getRunning: () => ({}), resumeStateMachine, isPushCompleted: vi.fn().mockResolvedValue(false) } as never,
    turnRepo,
    { info: vi.fn(), warn: vi.fn() },
    { getOrThrow: () => ({ name: 'devops', phases: PHASES }) } as never,
    { findByTask: () => [] } as never,
    new TaskTempFiles('/tmp', 'linux'),
  );
}

function endedTurn(run: RunRef, phase: string, status: 'completed' | 'questions'): void {
  const turn = turnRepo.create({ run, kind: 'phase', phase, nonce: `n-${run.runId}-${phase}` });
  turnRepo.markEnded(turn.id, { status, completionSource: 'azitoctl', confidence: 'explicit' });
  turnRepo.appendEvent(turn.id, { type: status === 'questions' ? 'questions' : 'complete', payload: '{"questions":[{"text":"old?"}]}', source: 'http' });
}

/** A first run that ended, then a second one that is working on `phase`. */
function twoRuns(phase: string): { first: RunRef; second: RunRef } {
  const first = taskRepo.startRun(taskId, { unitId: 1, serverName: 'local' });
  taskRepo.updateStatus(first, 'review');
  const second = taskRepo.startRun(taskId, { unitId: 1, serverName: 'local' });
  taskRepo.updateStatus(second, 'running');
  taskRepo.updateCurrentPhase(second, phase);
  return { first, second };
}

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (1, 'u')").run();
  taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  turnRepo = new SqliteAgentTurnRepository(db);
  taskId = taskRepo.create({ projectId: 1, unitId: 1, title: 't', createdByKind: 'operator', requirePlanApproval: true } as Parameters<SqliteTaskRepository['create']>[0]);
  resumeStateMachine.mockClear();
});

afterEach(() => db.close());

describe('startup recovery of a task with an earlier run', () => {
  it("does not take the earlier run's completion of the same phase for this run's", async () => {
    const first = taskRepo.startRun(taskId, { unitId: 1, serverName: 'local' });
    endedTurn(first, 'implementing', 'completed');
    taskRepo.updateStatus(first, 'review');
    const second = taskRepo.startRun(taskId, { unitId: 1, serverName: 'local' });
    taskRepo.updateStatus(second, 'running');
    taskRepo.updateCurrentPhase(second, 'implementing');

    await useCase().run();

    expect(taskRepo.findById(taskId)).toMatchObject({ status: 'running', currentPhase: 'implementing' });
    expect(resumeStateMachine).toHaveBeenCalledWith(1, second);
  });

  it("does not restore the earlier run's questions", async () => {
    const { first } = twoRuns('implementing');
    endedTurn(first, 'implementing', 'questions');

    await useCase().run();

    expect(taskRepo.findById(taskId)).toMatchObject({ status: 'running', pendingQuestions: null });
  });

  it("does not read the phase of an earlier run's prompt for a run that has none yet", async () => {
    const { first, second } = twoRuns('implementing');
    taskRepo.updateCurrentPhase(second, null);
    new SqliteExecutionLogRepository(db).append(first, 1, 'command', { type: 'phase_prompt', phase: 'reviewing' });

    await useCase().run();

    expect(taskRepo.findById(taskId)).toMatchObject({ status: 'running', currentPhase: null });
    expect(resumeStateMachine).not.toHaveBeenCalled();
  });

  it('leaves a running turn of the earlier run alone when it resumes this one', async () => {
    const { first, second } = twoRuns('implementing');
    const late = turnRepo.create({ run: first, kind: 'phase', phase: 'implementing', nonce: 'late' });
    const current = turnRepo.create({ run: second, kind: 'phase', phase: 'implementing', nonce: 'now' });

    await useCase().run();

    expect(turnRepo.findById(current.id)?.status).toBe('superseded');
    expect(turnRepo.findById(late.id)?.status).toBe('running');
  });
});
