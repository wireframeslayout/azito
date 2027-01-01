// The answers the screen of actions sends for a plan and its questions, through the hub's own route, hold and decision. Only
// what starts the worker is replaced.
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import { SqliteExecutionLogRepository } from '../../tasks/SqliteExecutionLogRepository';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteUnitRepository } from '../../units/SqliteUnitRepository';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { HeldAnswerService } from '../HeldAnswerService';
import heldAnswerRoutes from '../routes';
import { SqliteHeldAnswerRepository } from '../SqliteHeldAnswerRepository';
import { FakeClock } from '../testing/fakeClock';
import { runDecisionSource, type RunDecisionSourceDeps } from './runDecisionSource';

let db: SqliteDatabase;
let taskRepo: SqliteTaskRepository;
let app: FastifyInstance;
let service: HeldAnswerService;
let source: ReturnType<typeof runDecisionSource>;
let clock: FakeClock;
/** What would start the worker again: it records what it was asked and takes the step the real one takes before it does. */
let followUp: ReturnType<typeof vi.fn>;
let resume: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'p', 'p', 'main')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (2, 'u')").run();
  db.prepare("INSERT INTO servers (name, type) VALUES ('srv', 'local')").run();
  db.prepare("INSERT INTO project_servers (project_id, server_name, working_directory, branch) VALUES (1, 'srv', '/work', 'main')").run();
  taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  const windowRepo = new SqliteWindowRepository(db);
  followUp = vi.fn(async (_unitId: number, taskId: number, _text: string, options) => {
    const run = options.expected.run;
    options.transition(taskRepo.findByRun(run)!, run);
    options.onStarted(taskRepo.findById(taskId), run);
  });
  resume = vi.fn(async (_unitId: number, run, options) => {
    options.transition(taskRepo.findByRun(run)!, run);
    options.onStarted();
  });
  const deps: RunDecisionSourceDeps = {
    db, taskRepo,
    unitRepo: new SqliteUnitRepository(db),
    projectRepo: new SqliteProjectRepository(db, windowRepo),
    projectServerRepo: new SqliteProjectServerRepository(db),
    serverRepo: new SqliteServerRepository(db),
    logRepo: new SqliteExecutionLogRepository(db),
    executeTaskUseCase: { events: new EventEmitter(), enforceExecutionGate: vi.fn(), followUp, resumeStateMachine: resume } as never,
    warn: () => {},
  };
  source = runDecisionSource(deps);
  clock = new FakeClock();
  service = new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db),
    sources: { action: source, session_request: source, wiki_proposal: source, run_decision: source, execution_approval: source, run_step: source, run_item: source, automation_fire: source },
    blocked: () => null, clock, delayMs: 5000, changed: () => {}, warn: () => {},
  });
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = { class: 'operator' }; });
  await app.register(heldAnswerRoutes, { heldAnswerService: service });
});

afterEach(async () => {
  service.stop();
  await app.close();
  db.close();
});

/** A task of the project whose run stopped for a person. */
function waitingTask(status: 'phase_review' | 'waiting_input', content: string): number {
  const taskId = taskRepo.create({
    projectId: 1, unitId: 2, serverName: 'srv', title: 'task', description: 'd', status: 'open', currentPhase: null, selfReviewCount: 0,
    priority: 0, tmuxWindow: null, selfReviewMaxAttempts: null, requirePlanApproval: true, source: 'local', sourceRef: null,
    worktreePath: null, worktreeBranch: null, baseBranch: 'main', targetBranch: null, skipPr: false, workingDirectory: null, branch: null,
    planMarkdown: null, pendingQuestions: null, changedFiles: null, summaryJson: null, prUrl: null, agentSessionId: null,
    reviewSubagent: null, implementSubagent: null, sleepAfterPush: null, inputTrust: 'trusted', executionApprovedFingerprintHash: null,
    pendingOperation: null, pendingOperationWindowId: null, pendingOperationPriorStatus: null, pendingFollowUpBody: null,
    pendingFollowUpPhases: null, createdByKind: 'operator', createdById: null, createdViaGeneration: null,
  });
  const { runId } = taskRepo.currentRun(taskId);
  const column = status === 'phase_review' ? 'plan_markdown' : 'pending_questions';
  db.prepare(`UPDATE runs SET status = ?, started_at = datetime('now'), current_phase = 'planning', ${column} = ? WHERE id = ?`).run(status, content, runId);
  return taskId;
}

/** Holds what the screen sends for the one item that waits, and lets the five seconds pass. */
async function answer(body: object, openedDetail?: boolean): Promise<string> {
  const [item] = source.list();
  const id = randomUUID();
  const response = await app.inject({
    method: 'POST', url: '/api/held-answers',
    payload: { id, source: 'run_decision', itemId: item.itemId, rev: item.rev, answer: body, ...(openedDetail && { openedDetail }) },
  });
  expect(response.statusCode).toBe(201);
  await clock.advance(5000);
  return id;
}
const stateOf = (id: string) => (db.prepare('SELECT state FROM held_answers WHERE id = ?').get(id) as { state: string }).state;

describe('the answer of the screen reaches the hub\'s decision', () => {
  it('approves a plan: the run goes on to implementing', async () => {
    const taskId = waitingTask('phase_review', '# Plan');
    const id = await answer({ action: 'approve' }, true);
    await vi.waitFor(() => expect(stateOf(id)).toBe('sent'));
    expect(resume).toHaveBeenCalledTimes(1);
    expect(taskRepo.findById(taskId)).toMatchObject({ status: 'running', currentPhase: 'implementing', planMarkdown: '# Plan' });
  });

  it('answers the questions of a plan: the worker is given each question with its answer', async () => {
    const taskId = waitingTask('waiting_input', JSON.stringify([
      { text: 'Where?', type: 'select', options: ['staging', 'production'] }, { text: 'Why?', type: 'text' },
    ]));
    const id = await answer({ action: 'answer', answers: [{ index: 0, value: 1 }, { index: 1, value: 'because' }] });
    await vi.waitFor(() => expect(stateOf(id)).toBe('sent'));
    expect(followUp).toHaveBeenCalledTimes(1);
    expect(followUp.mock.calls[0][2]).toContain('Q: Where?\nA: production\n\nQ: Why?\nA: because');
    expect(taskRepo.findById(taskId)).toMatchObject({ status: 'in_progress', pendingQuestions: null });
  });
});
