import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../../shared/db/Database';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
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
const PLATFORM = resolveCurrentHostEnv().platform;

let db: Database.Database;
let taskRepo: SqliteTaskRepository;
let turnRepo: SqliteAgentTurnRepository;
let logRepo: SqliteExecutionLogRepository;
let tmpDir: string;
let taskId: number;
let run: RunRef;
let rounds: number;
const resumeStateMachine = vi.fn().mockResolvedValue(undefined);
/** What the hub tells its screens and phones of. */
const events = new EventEmitter();
let told: string[];
events.on('log', (entry: { type: string; content: { status?: string } }) => { if (entry.type === 'status_change') told.push(entry.content.status!); });

function recover(mode: Mode): Promise<void> {
  // A local server carries the hub's own OS (`SqliteServerRepository`), which decides how the recorded paths are read.
  const server = { name: 'local', type: 'local', hostProfile: { platform: PLATFORM, arch: 'x64' } };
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
    {
      events, getRunning: () => ({}), resumeStateMachine, isPushCompleted: vi.fn().mockResolvedValue(false),
      peekPhaseOutput: async (_server: unknown, file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').trim() || null : null),
    } as never,
    turnRepo,
    { info: vi.fn(), warn: vi.fn() },
    { getOrThrow: () => ({ name: 'devops', phases: PHASES }) } as never,
    { findByTask: () => [] } as never,
    new TaskTempFiles(tmpDir, PLATFORM),
  ).run();
}

interface Answer {
  /** The agent said it was done (marker, or a completed turn). */
  done?: boolean;
  /** What it wrote into the output file. */
  file?: string;
  /** What it reported with the completion (http-signal only). */
  reported?: string;
}

const finished = (mode: Mode, plan: string): Answer => (mode === 'http-signal' ? { done: true, reported: plan } : { done: true, file: plan });

/** Records what a prompt and the agent's answer to it leave behind. */
function sendPrompt(mode: Mode, kind: 'phase' | 'follow_up', { done = false, file, reported }: Answer = {}): { outputFilePath: string } {
  const nonce = `n${run.runId}x${++rounds}`;
  const doneMarker = `AZITO_DONE_${taskId}_${nonce}`;
  const temp = new TaskTempFiles(tmpDir, PLATFORM);
  const signalFilePath = temp.pipeFile({ type: 'local' }, `g2-${taskId}-sig`, rounds);
  const outputFilePath = temp.outputFile({ type: 'local' }, taskId, nonce);
  const turn = mode === 'http-signal'
    ? turnRepo.create({ run, kind, phase: kind === 'phase' ? 'planning' : null, nonce })
    : null;
  logRepo.append(run, 1, 'command', {
    type: `${kind}_prompt`, ...(kind === 'phase' ? { phase: 'planning' } : {}), doneMarker, outputFilePath,
    ...(mode === 'tmux-pipe' ? { signalFilePath } : {}),
  });
  if (file !== undefined) fs.writeFileSync(outputFilePath, file);
  if (!done) return { outputFilePath };
  if (!turn) {
    fs.writeFileSync(signalFilePath, `${doneMarker}\n`);
    return { outputFilePath };
  }
  turnRepo.markEnded(turn.id, { status: 'completed', completionSource: 'azitoctl', confidence: 'explicit' });
  turnRepo.appendEvent(turn.id, { type: 'complete', payload: JSON.stringify(reported === undefined ? {} : { output: reported }), source: 'http' });
  return { outputFilePath };
}

/** The first plan is being made; `finishFirstPlan` is the agent finishing it later. */
function sendUnfinishedFirstPlan(mode: Mode): { doneMarker: string; signalFilePath: string | undefined } {
  sendPrompt(mode, 'phase');
  const log = logRepo.findByRun(run).filter((l) => l.type === 'command').at(-1);
  return JSON.parse(log?.content ?? '{}') as { doneMarker: string; signalFilePath: string | undefined };
}

function finishFirstPlan(mode: Mode, plan: string, { doneMarker, signalFilePath }: { doneMarker: string; signalFilePath: string | undefined }): void {
  if (signalFilePath) {
    const log = logRepo.findByRun(run).find((l) => l.content.includes('phase_prompt'));
    fs.writeFileSync((JSON.parse(log?.content ?? '{}') as { outputFilePath: string }).outputFilePath, plan);
    fs.writeFileSync(signalFilePath, `${doneMarker}\n`);
    return;
  }
  const turn = turnRepo.findLatestByRunPhase(run, 'planning');
  if (!turn) throw new Error(`no planning turn (${mode})`);
  turnRepo.markEnded(turn.id, { status: 'completed', completionSource: 'azitoctl', confidence: 'explicit' });
  turnRepo.appendEvent(turn.id, { type: 'complete', payload: JSON.stringify({ output: plan }), source: 'http' });
}

function startFollowUp(instruction: string): void {
  taskRepo.updateStatus(run, 'in_progress');
  logRepo.append(run, 1, 'status_change', { status: 'follow_up_started', comment: instruction });
}

function requestChanges(feedback = FEEDBACK): void {
  logRepo.append(run, 1, 'status_change', { status: 'plan_changes_requested', feedback });
  taskRepo.updateStatus(run, 'in_progress');
  taskRepo.updateCurrentPhase(run, 'planning');
}

/** A plan is saved and a person is asked about it. */
function present(plan: string): void {
  taskRepo.updateRun(run, { planMarkdown: plan });
  logRepo.append(run, 1, 'status_change', { status: 'phase_review' });
  taskRepo.updateStatus(run, 'phase_review');
}

function reviewedFirstPlan(mode: Mode): void {
  sendPrompt(mode, 'phase', finished(mode, 'first plan'));
  present('first plan');
}

/** A plain follow-up rewrote the reviewed plan. */
function secondPlan(mode: Mode): void {
  reviewedFirstPlan(mode);
  startFollowUp('Add a test');
  sendPrompt(mode, 'follow_up', finished(mode, 'second plan'));
  present('second plan');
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
  told = [];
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

describe('startup recovery around a plan review (http-signal, completion without output)', () => {
  it('reads the revised plan from the recorded output file', async () => {
    createTask(true);
    reviewedFirstPlan('http-signal');
    requestChanges();
    startFollowUp(FEEDBACK);
    sendPrompt('http-signal', 'follow_up', { done: true, file: 'revised plan' });

    await recover('http-signal');

    expectAwaitingApproval('revised plan');
    expect(messages().at(-1)).toContain('already written');
  });
});

describe.each<Mode>(['tmux-pipe', 'http-signal'])('startup recovery around a plan review (%s)', (mode) => {
  describe('when approval is required', () => {
    beforeEach(() => createTask(true));

    it('waits for approval when the first plan was just finished', async () => {
      sendPrompt(mode, 'phase', finished(mode, 'first plan'));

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
      startFollowUp(FEEDBACK);
      sendPrompt(mode, 'follow_up');

      await recover(mode);

      expectAwaitingApproval('first plan');
      expect(messages().at(-1)).toContain('may not have reached the agent');
      expect(messages().at(-1)).toContain('after plan changes were requested');
    });

    it('shows the revised plan when it had just been written', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      startFollowUp(FEEDBACK);
      sendPrompt(mode, 'follow_up', finished(mode, 'revised plan'));

      await recover(mode);

      expectAwaitingApproval('revised plan');
      expect(messages().at(-1)).toContain('already written');
      expect(messages().at(-1)).not.toContain('send it again');
    });

    it('does not ask to resend when the revision may be written but was not reported done', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      startFollowUp(FEEDBACK);
      sendPrompt(mode, 'follow_up', { file: 'half a plan' });

      await recover(mode);

      expectAwaitingApproval('first plan');
      expect(messages().at(-1)).toContain('partly or fully written');
      expect(messages().at(-1)).not.toContain('may not have reached');
    });

    it('keeps the current plan when the revision wrote nothing', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      startFollowUp(FEEDBACK);
      sendPrompt(mode, 'follow_up', { done: true, file: '  \n' });

      await recover(mode);

      expectAwaitingApproval('first plan');
    });

    it("does not take an earlier request's revision for the latest one's", async () => {
      reviewedFirstPlan(mode);
      requestChanges('first request');
      startFollowUp('first request');
      sendPrompt(mode, 'follow_up', finished(mode, 'first revision'));
      present('first revision, with a note');
      requestChanges('second request');

      await recover(mode);

      expectAwaitingApproval('first revision, with a note');
      expect(messages().at(-1)).toContain('may not have reached the agent');
      expect(messages().at(-1)).toContain('second request');
    });

    it("keeps a follow-up's plan when the next follow-up was cut off, and says what was asked", async () => {
      secondPlan(mode);
      startFollowUp('Split step two');
      sendPrompt(mode, 'follow_up');

      await recover(mode);

      expectAwaitingApproval('second plan');
      expect(messages().at(-1)).toContain('while a follow-up instruction was being handled');
      expect(messages().at(-1)).toContain('Instruction: "Split step two"');
    });

    it("keeps a follow-up's plan when the hub died right after saving it", async () => {
      reviewedFirstPlan(mode);
      startFollowUp('Add a test');
      const { outputFilePath } = sendPrompt(mode, 'follow_up', finished(mode, 'second plan'));
      taskRepo.updateRun(run, { planMarkdown: 'second plan' });
      fs.rmSync(outputFilePath, { force: true });

      await recover(mode);

      expectAwaitingApproval('second plan');
    });

    it("takes a finished follow-up's plan that was not saved yet", async () => {
      reviewedFirstPlan(mode);
      startFollowUp('Add a test');
      sendPrompt(mode, 'follow_up', finished(mode, 'second plan'));

      await recover(mode);

      expectAwaitingApproval('second plan');
    });

    it('shows the first plan when a follow-up was sent while it was being made', async () => {
      const { doneMarker, signalFilePath } = sendUnfinishedFirstPlan(mode);
      startFollowUp('Add a test');
      finishFirstPlan(mode, 'first plan', { doneMarker, signalFilePath });

      await recover(mode);

      expectAwaitingApproval('first plan');
      expect(messages().at(-1)).toContain('Instruction: "Add a test"');
    });

    it('quotes only what the person wrote when phases were chosen for the follow-up', async () => {
      secondPlan(mode);
      startFollowUp('## Phase: planning\nA long skill text\n\n## User Instructions\nSplit step two');

      await recover(mode);

      expect(messages().at(-1)).toContain('Instruction: "Split step two"');
      expect(messages().at(-1)).not.toContain('A long skill text');
    });

    it('says so when the hub died before a follow-up instruction was recorded', async () => {
      secondPlan(mode);
      taskRepo.updateStatus(run, 'in_progress');

      await recover(mode);

      expectAwaitingApproval('second plan');
      expect(messages().at(-1)).toContain('If you sent a follow-up instruction');
    });

    it('goes on implementing when the hub died after approval, before the implementing prompt', async () => {
      reviewedFirstPlan(mode);
      requestChanges();
      startFollowUp(FEEDBACK);
      sendPrompt(mode, 'follow_up', finished(mode, 'revised plan'));
      present('revised plan');
      logRepo.append(run, 1, 'status_change', { status: 'plan_approved' });
      taskRepo.updateStatus(run, 'running');
      taskRepo.updateCurrentPhase(run, 'implementing');

      await recover(mode);

      expect(taskRepo.findById(taskId)).toMatchObject({ status: 'running', currentPhase: 'implementing' });
      expect(resumeStateMachine).toHaveBeenCalledWith(1, run);
    });
  });

  it('still reviews requested changes when the hub dies again at any write of the recovery, with approval switched off', async () => {
    createTask(true);
    reviewedFirstPlan(mode);
    requestChanges();
    taskRepo.update(taskId, { requirePlanApproval: false });
    for (const write of [
      vi.spyOn(taskRepo, 'updateStatus'),
      vi.spyOn(logRepo, 'append'),
    ]) {
      write.mockImplementationOnce(() => { throw new Error('the hub died'); });
      await recover(mode).catch(() => undefined);
      write.mockRestore();
    }

    await recover(mode);

    expectAwaitingApproval('first plan');
  });

  it('reviews requested changes even when approval was switched off afterwards', async () => {
    createTask(true);
    reviewedFirstPlan(mode);
    requestChanges();
    taskRepo.update(taskId, { requirePlanApproval: false });

    await recover(mode);

    expectAwaitingApproval('first plan');
  });

  it('goes on to the next phase when approval is not required', async () => {
    createTask(false);
    sendPrompt(mode, 'phase', finished(mode, 'first plan'));

    await recover(mode);

    expect(taskRepo.findById(taskId)).toMatchObject({ status: 'running', currentPhase: 'implementing' });
    expect(resumeStateMachine).toHaveBeenCalledWith(1, run);
  });
});

it('tells of the plan it returns to review, with a record of its own', async () => {
  createTask(true);
  reviewedFirstPlan('http-signal');
  requestChanges();
  await recover('http-signal');
  expectAwaitingApproval('first plan');
  expect(told).toEqual(['phase_review']);
});
