import fs from 'fs';
import os from 'os';
import path from 'path';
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

// A hub that died around a plan review: nothing may be implemented that nobody approved.

type Mode = 'tmux-pipe' | 'http-signal';

const PHASES = [
  { name: 'planning', planApproval: true, pushVerify: false },
  { name: 'implementing', planApproval: false, pushVerify: false },
];
const FEEDBACK = 'Keep the old endpoint';

let db: Database.Database;
let taskRepo: SqliteTaskRepository;
let turnRepo: SqliteAgentTurnRepository;
let logRepo: SqliteExecutionLogRepository;
let tmpDir: string;
let taskId: number;
let run: RunRef;
let rounds: number;
const resumeStateMachine = vi.fn().mockResolvedValue(undefined);

function recover(mode: Mode): Promise<void> {
  const server = { name: 'local', type: 'local' };
  const tmux = {
    resolvePane: vi.fn().mockResolvedValue('%0'), probePane: vi.fn().mockResolvedValue({ alive: true, verified: true }),
    sendKeysToHandle: vi.fn().mockResolvedValue(undefined),
  };
  return new RecoverStuckTasksUseCase(
    taskRepo,
    { findById: () => ({ id: 1, unitType: 'devops', workerExecutionMode: mode }) } as never,
    { findByName: () => server } as never,
    { findById: () => ({ id: 1, defaultUnitId: 1 }) } as never,
    { find: () => null, findByProject: () => [{ projectId: 1, serverName: 'local', tmuxSession: 'azito' }] } as never,
    logRepo,
    { resolve: () => ({ ...tmux, kind: 'tmux' }), availabilityFor: () => ({ available: true }), supportedKinds: () => ['tmux'] } as never,
    { getRunning: () => ({}), resumeStateMachine, isPushCompleted: vi.fn().mockResolvedValue(false) } as never,
    turnRepo,
    { info: vi.fn(), warn: vi.fn() },
    { getOrThrow: () => ({ name: 'devops', phases: PHASES }) } as never,
    { findByTask: () => [] } as never,
    new TaskTempFiles(tmpDir, 'linux'),
  ).run();
}

/** Records what a prompt leaves behind; `output` is what the agent wrote, when it finished. */
function sendPrompt(mode: Mode, kind: 'phase' | 'follow_up', output?: string): void {
  const nonce = `n${run.runId}x${++rounds}`;
  const doneMarker = `AZITO_DONE_${taskId}_${nonce}`;
  const temp = new TaskTempFiles(tmpDir, 'linux');
  const signalFilePath = temp.pipeFile({ type: 'local' }, `g2-${taskId}-sig`, rounds);
  const outputFilePath = temp.outputFile({ type: 'local' }, taskId, nonce);
  const turn = mode === 'http-signal'
    ? turnRepo.create({ run, kind, phase: kind === 'phase' ? 'planning' : null, nonce })
    : null;
  logRepo.append(run, 1, 'command', {
    type: `${kind}_prompt`, ...(kind === 'phase' ? { phase: 'planning' } : {}), doneMarker, outputFilePath,
    ...(mode === 'tmux-pipe' ? { signalFilePath } : {}),
  });
  if (output === undefined) return;
  if (turn) {
    turnRepo.markEnded(turn.id, { status: 'completed', completionSource: 'azitoctl', confidence: 'explicit' });
    turnRepo.appendEvent(turn.id, { type: 'complete', payload: JSON.stringify({ output }), source: 'http' });
  } else {
    fs.writeFileSync(outputFilePath, output);
    fs.writeFileSync(signalFilePath, `${doneMarker}\n`);
  }
}

function requestChanges(feedback = FEEDBACK): void {
  logRepo.append(run, 1, 'status_change', { status: 'plan_changes_requested', feedback });
  taskRepo.updateStatus(run, 'in_progress');
  taskRepo.updateCurrentPhase(run, 'planning');
}

/** The first plan was written and saved, and a person was asked about it. */
function reviewedFirstPlan(mode: Mode): void {
  sendPrompt(mode, 'phase', 'first plan');
  taskRepo.updateRun(run, { planMarkdown: 'first plan' });
  taskRepo.updateStatus(run, 'phase_review');
}

function messages(): string[] {
  return logRepo.findByRun(run)
    .filter((l) => l.type === 'status_change')
    .map((l) => (JSON.parse(l.content) as { message?: string }).message ?? '');
}

function expectAwaitingApproval(plan: string | null): void {
  expect(taskRepo.findById(taskId)).toMatchObject({ status: 'phase_review', currentPhase: 'planning', planMarkdown: plan });
  expect(resumeStateMachine).not.toHaveBeenCalled();
}

function createTask(requirePlanApproval: boolean): void {
  taskId = taskRepo.create({ projectId: 1, unitId: 1, title: 't', createdByKind: 'operator', requirePlanApproval } as Parameters<SqliteTaskRepository['create']>[0]);
  run = taskRepo.startRun(taskId, { unitId: 1, serverName: 'local' });
  taskRepo.updateStatus(run, 'running');
  taskRepo.updateCurrentPhase(run, 'planning');
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-plan-recovery-'));
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (1, 'u')").run();
  taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  turnRepo = new SqliteAgentTurnRepository(db);
  logRepo = new SqliteExecutionLogRepository(db);
  rounds = 0;
  resumeStateMachine.mockClear();
});

afterEach(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe.each<Mode>(['tmux-pipe', 'http-signal'])('startup recovery around a plan review (%s)', (mode) => {
  describe('when approval is required', () => {
    beforeEach(() => createTask(true));

    it('waits for approval when the first plan was just finished', async () => {
      sendPrompt(mode, 'phase', 'first plan');

      await recover(mode);

      expectAwaitingApproval('first plan');
    });

    it('goes back to review right after changes were requested, and says what was asked', async () => {
      reviewedFirstPlan(mode);
      requestChanges();

      await recover(mode);

      expectAwaitingApproval('first plan');
      expect(messages().at(-1)).toContain('may not have reached the agent');
      expect(messages().at(-1)).toContain(`Requested changes: "${FEEDBACK}"`);
    });

    it('goes back to review when the revision had only started', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      sendPrompt(mode, 'follow_up');

      await recover(mode);

      expectAwaitingApproval('first plan');
      expect(messages().at(-1)).toContain('may not have reached the agent');
    });

    it('shows the revised plan when it had just been written', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      sendPrompt(mode, 'follow_up', 'revised plan');

      await recover(mode);

      expectAwaitingApproval('revised plan');
      expect(messages().at(-1)).toContain('already written');
      expect(messages().at(-1)).not.toContain('send it again');
    });

    it('keeps the current plan when the revision wrote nothing', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      sendPrompt(mode, 'follow_up', '  \n');

      await recover(mode);

      expectAwaitingApproval('first plan');
    });

    it("does not take an earlier request's revision for the latest one's", async () => {
      reviewedFirstPlan(mode);
      requestChanges('first request');
      sendPrompt(mode, 'follow_up', 'first revision');
      taskRepo.updateRun(run, { planMarkdown: 'first revision, with a note' });
      requestChanges('second request');

      await recover(mode);

      expectAwaitingApproval('first revision, with a note');
      expect(messages().at(-1)).toContain('may not have reached the agent');
      expect(messages().at(-1)).toContain('second request');
    });

    it('does not ask to resend a request that already led back to review', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      sendPrompt(mode, 'follow_up', 'revised plan');
      taskRepo.updateRun(run, { planMarkdown: 'revised plan' });
      logRepo.append(run, 1, 'status_change', { status: 'phase_review' });
      taskRepo.updateStatus(run, 'in_progress');

      await recover(mode);

      expectAwaitingApproval('revised plan');
      expect(messages().join('')).not.toContain('plan changes were requested');
    });

    it('goes on implementing when the hub died after approval, before the implementing prompt', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      sendPrompt(mode, 'follow_up', 'revised plan');
      logRepo.append(run, 1, 'status_change', { status: 'plan_approved' });
      taskRepo.updateStatus(run, 'running');
      taskRepo.updateCurrentPhase(run, 'implementing');

      await recover(mode);

      expect(taskRepo.findById(taskId)).toMatchObject({ status: 'running', currentPhase: 'implementing' });
      expect(resumeStateMachine).toHaveBeenCalledWith(1, run);
    });
  });

  it('goes on to the next phase when approval is not required', async () => {
    createTask(false);
    sendPrompt(mode, 'phase', 'first plan');

    await recover(mode);

    expect(taskRepo.findById(taskId)).toMatchObject({ status: 'running', currentPhase: 'implementing' });
    expect(resumeStateMachine).toHaveBeenCalledWith(1, run);
  });
});
