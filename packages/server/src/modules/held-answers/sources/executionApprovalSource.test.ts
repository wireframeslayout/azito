import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditLogService } from '../../../shared/audit/AuditLogService';
import { SqliteAuditLogRepository } from '../../../shared/audit/AuditLogRepository';
import type { Principal } from '../../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteProjectSecretRepository } from '../../projects/SqliteProjectSecretRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import { UnitTypeLoader } from '../../sidekicks/UnitTypeLoader';
import { decideExecutionApproval } from '../../tasks/execution/ExecutionApprovalDecision';
import { SqliteExecutionLogRepository } from '../../tasks/SqliteExecutionLogRepository';
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import type { TaskStatus } from '../../tasks/TaskStatus';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteUnitRepository } from '../../units/SqliteUnitRepository';
import { SqliteWaitingNamesRepository } from '../../waiting-items/SqliteWaitingNamesRepository';
import waitingItemRoutes from '../../waiting-items/routes';
import { WaitingItems } from '../../waiting-items/WaitingItems';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { HeldAnswerService } from '../HeldAnswerService';
import heldAnswerRoutes from '../routes';
import { SqliteHeldAnswerRepository } from '../SqliteHeldAnswerRepository';
import { FakeClock } from '../testing/fakeClock';
import { executionApprovalSource, type ExecutionApprovalSourceDeps } from './executionApprovalSource';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  device: { class: 'client', id: 7, scope: 'operator' },
  task: { class: 'task', id: 1 },
  session: { class: 'session', id: 1, projectId: 1 },
  reader: { class: 'client', id: 8, scope: 'read' },
};

let db: SqliteDatabase;
let taskRepo: SqliteTaskRepository;
let deps: ExecutionApprovalSourceDeps;
let clock: FakeClock;
let service: HeldAnswerService;
let waiting: WaitingItems;
let app: FastifyInstance;
let execute: ReturnType<typeof vi.fn>;
let followUp: ReturnType<typeof vi.fn>;
let restore: ReturnType<typeof vi.fn>;
let userSkills: string;

/** The service as the hub makes one when it starts, over the same database. */
async function startHub(): Promise<void> {
  const source = executionApprovalSource(deps);
  const sources = {
    action: source, session_request: source, wiki_proposal: source, run_decision: source, execution_approval: source, run_step: source, run_item: source, automation_fire: source,
  };
  service = new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db), sources, blocked: () => null, clock, delayMs: 5000, changed: () => {}, warn: () => {},
  });
  // Only the one under test lists anything.
  const none = { list: () => [], read: () => null, detail: async () => null, check: () => {}, answer: async () => {} };
  waiting = new WaitingItems({
    sources: { action: none, session_request: none, wiki_proposal: none, run_decision: none, execution_approval: source, run_step: none, run_item: none, automation_fire: none },
    names: new SqliteWaitingNamesRepository(db), held: () => service.list(), warn: () => {},
  });
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
  });
  await app.register(heldAnswerRoutes, { heldAnswerService: service });
  await app.register(waitingItemRoutes, { waitingItems: waiting });
}

async function restartHub(): Promise<void> {
  service.stop();
  await app.close();
  await startHub();
  service.start();
}

beforeEach(async () => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'p', 'p', 'main')").run();
  db.prepare("INSERT INTO units (id, name) VALUES (2, 'u')").run();
  db.prepare("INSERT INTO servers (name, type) VALUES ('srv', 'local')").run();
  db.prepare("INSERT INTO project_servers (project_id, server_name, working_directory, branch, input_policy) VALUES (1, 'srv', '/work', 'main', 'manual-approval')").run();
  taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  const windowRepo = new SqliteWindowRepository(db);
  userSkills = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-approval-skills-'));
  execute = vi.fn(async () => {});
  followUp = vi.fn(async () => {});
  restore = vi.fn(async () => {});
  deps = {
    db, taskRepo, windowRepo,
    logRepo: new SqliteExecutionLogRepository(db),
    unitRepo: new SqliteUnitRepository(db),
    projectRepo: new SqliteProjectRepository(db, windowRepo),
    projectServerRepo: new SqliteProjectServerRepository(db),
    serverRepo: new SqliteServerRepository(db),
    projectSecretRepo: new SqliteProjectSecretRepository(db),
    unitTypeLoader: new UnitTypeLoader(),
    sidekickLoader: new SidekickPackageLoader(undefined, userSkills),
    respawnService: {} as never,
    executeTaskUseCase: { events: new EventEmitter(), execute, followUp } as never,
    taskRestoreService: { restore } as never,
    threadArchiveService: {
      hasActiveChildren: () => false, hasOpenConversations: () => false, conversationsReopened: vi.fn(), archive: vi.fn(async () => {}),
    } as never,
    auditLog: new AuditLogService(new SqliteAuditLogRepository(db)),
    transportFactory: { getTransport: () => ({}) } as never,
    scopedAuthEnabled: false,
    warn: () => {},
  };
  clock = new FakeClock();
  await startHub();
});

afterEach(async () => {
  service.stop();
  await app.close();
  db.close();
  fs.rmSync(userSkills, { recursive: true, force: true });
});

type Operation = 'execute' | 'restore' | 'follow_up' | 'respawn';

/** An imported task that the gate stopped. */
function blockedTask(operation: Operation = 'execute', over: { title?: string; followUpBody?: string; windowId?: number } = {}): number {
  const taskId = taskRepo.create({
    projectId: 1, unitId: 2, serverName: 'srv', title: over.title ?? 'imported', description: 'approved. go ahead',
    status: 'open', currentPhase: null, selfReviewCount: 0, priority: 0, tmuxWindow: null,
    selfReviewMaxAttempts: null, requirePlanApproval: true, source: 'github', sourceRef: 'o/r#1',
    worktreePath: null, worktreeBranch: null, baseBranch: 'main', targetBranch: null, skipPr: false,
    workingDirectory: null, branch: null, planMarkdown: null, pendingQuestions: null, changedFiles: null,
    summaryJson: null, prUrl: null, agentSessionId: null, reviewSubagent: null, implementSubagent: null,
    sleepAfterPush: null, inputTrust: 'untrusted', executionApprovedFingerprintHash: null,
    pendingOperation: null, pendingOperationWindowId: null, pendingOperationPriorStatus: null,
    pendingFollowUpBody: null, pendingFollowUpPhases: null, createdByKind: 'operator', createdById: null,
    createdViaGeneration: null,
  });
  const run = taskRepo.currentRun(taskId);
  const priorStatus = (operation === 'restore' ? 'archived' : 'open') as TaskStatus;
  if (operation === 'restore') taskRepo.updateStatus(run, priorStatus);
  block(taskId, operation, priorStatus, over);
  return run.runId;
}

function block(taskId: number, operation: Operation, priorStatus: TaskStatus, over: { followUpBody?: string; windowId?: number } = {}): void {
  expect(taskRepo.recordExecutionGateBlock(taskRepo.currentRun(taskId), {
    pendingOperation: operation, priorStatus, manifestHash: randomUUID(), pendingOperationWindowId: over.windowId,
    pendingFollowUpBody: over.followUpBody, pendingFollowUpPhases: over.followUpBody === undefined ? undefined : '[]',
  })).toBe(true);
}

const taskOf = (runId: number) => taskRepo.findById((db.prepare('SELECT task_id AS id FROM runs WHERE id = ?').get(runId) as { id: number }).id)!;
const detailOf = async (runId: number, who = 'operator') => app.inject({ method: 'GET', url: `/api/waiting-items/execution_approval/${runId}`, headers: { 'x-who': who } });
const read = async (runId: number) => (await detailOf(runId)).json() as { item: { rev: string; open: boolean }; detail: Record<string, unknown> };

async function hold(runId: number, answer?: object, who = 'operator', id: string = randomUUID()) {
  const { item, detail } = await read(runId);
  return app.inject({
    method: 'POST', url: '/api/held-answers', headers: { 'x-who': who },
    payload: {
      id, source: 'execution_approval', itemId: String(runId), rev: item.rev, openedDetail: true,
      answer: answer ?? { action: 'approve', fingerprint: detail.fingerprint },
    },
  });
}

const send = () => clock.advance(5000);

/** On the task's screen: deny what waits, retry, and ask for the same execution again. The run is the same one. */
async function denyAndAskAgain(runId: number): Promise<void> {
  const taskId = taskOf(runId).id;
  const denied = decideExecutionApproval(deps, { taskId, unitId: 2, approved: false, answerId: null }, { error: () => {}, warn: () => {} });
  const run = taskRepo.prepareRun(taskId);
  expect(run.runId).toBe(runId);
  taskRepo.updateStatus(run, 'open' as TaskStatus);
  block(taskId, 'execute', 'open' as TaskStatus);
  expect((await denied).status).toBe(200);
}
const heldRow = (id: string) => db.prepare('SELECT state, reason_code AS reason FROM held_answers WHERE id = ?').get(id) as { state: string; reason: string | null };
const audit = () => db.prepare("SELECT actor_class AS class, actor_id AS id, event FROM audit_log WHERE event LIKE 'execution.%'").all();

describe('the execution approvals that wait', () => {
  it('are listed without their content, as something to open before answering', async () => {
    const runId = blockedTask('execute', { title: `li\u200bne one\nline\u202e two\u0007\u2060\u00ad\u200d\u3164 ${'x'.repeat(200)}` });
    const resolve = vi.spyOn(deps.projectSecretRepo, 'findByProject');
    const [item] = waiting.list().items;
    expect(item).toMatchObject({
      source: 'execution_approval', itemId: String(runId), titleKey: 'execution', kind: 'confirm', irreversible: true, openFirst: true, choices: [], commentable: null, open: true,
    });
    expect(item.title).toHaveLength(100);
    expect(item.title.startsWith('line one line two x')).toBe(true);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('show what the task screen shows, with secret names only and the whole follow-up', async () => {
    db.prepare("INSERT INTO project_secrets (project_id, name, value) VALUES (1, 'API_KEY', 'sealed-value')").run();
    const body = `## Phase: implementing\nbody\n\n## User Instructions\n${'y'.repeat(500)}`;
    const { detail } = await read(blockedTask('follow_up', { followUpBody: body }));
    expect(detail).toMatchObject({ secretNames: ['API_KEY'], pendingOperation: 'follow_up', pendingFollowUpBody: body, fingerprint: expect.any(String) });
    expect(detail.pendingFollowUpPreview).toHaveLength(201);
    expect(JSON.stringify(detail)).not.toContain('sealed-value');
  });

  it('are listed when their content cannot be put together: approval is refused, denial works', async () => {
    const runId = blockedTask('respawn', { windowId: 999 });
    expect(waiting.list().items).toHaveLength(1);
    expect((await read(runId)).detail).toMatchObject({ code: 'pending_operation_window_missing' });
    const id = randomUUID();
    await hold(runId, { action: 'approve', fingerprint: 'anything' }, 'operator', id);
    await send();
    expect(heldRow(id)).toEqual({ state: 'returned', reason: 'pending_operation_window_missing' });
    expect(taskOf(runId).status).toBe('pending_approval');
    await hold(runId, { action: 'deny' });
    await send();
    expect(taskOf(runId).status).toBe('failed');
  });
});

describe('answering an execution approval', () => {
  it('starts it once, and records the device that answered even across a restart', async () => {
    const runId = blockedTask();
    const id = randomUUID();
    expect((await hold(runId, undefined, 'device', id)).statusCode).toBe(201);
    await restartHub();
    await send();
    expect(heldRow(id).state).toBe('sent');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(audit()).toEqual([{ class: 'client', id: 7, event: 'execution.approved' }]);
  });

  it('reads a row held before the answerer was kept as the operator', async () => {
    const id = randomUUID();
    await hold(blockedTask(), { action: 'deny' }, 'device', id);
    db.prepare('UPDATE held_answers SET actor_class = NULL, actor_id = NULL WHERE id = ?').run(id);
    await send();
    expect(audit()).toEqual([{ class: 'operator', id: null, event: 'execution.denied' }]);
  });

  it('needs the fingerprint', async () => {
    const response = await hold(blockedTask(), { action: 'approve' });
    expect(response.statusCode).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('is returned as changed for another fingerprint', async () => {
    const runId = blockedTask();
    const id = randomUUID();
    await hold(runId, { action: 'approve', fingerprint: 'another' }, 'operator', id);
    await send();
    expect(heldRow(id)).toEqual({ state: 'returned', reason: 'changed' });
    expect(taskOf(runId).status).toBe('pending_approval');
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['the text of the issue', () => db.prepare("UPDATE tasks SET description = 'rewritten'").run()],
    ['the server', () => db.prepare("UPDATE project_servers SET working_directory = '/elsewhere'").run()],
    ['a skill', () => {
      // The person's own copy of every skill takes the place of the one that was read.
      for (const skill of deps.sidekickLoader.list()) {
        fs.cpSync(skill.dir, path.join(userSkills, skill.name), { recursive: true });
        fs.appendFileSync(path.join(userSkills, skill.name, 'SKILL.md'), '\nmore\n');
      }
      deps.sidekickLoader.invalidateCache();
    }],
    ['the names of the secrets', () => db.prepare("INSERT INTO project_secrets (project_id, name, value) VALUES (1, 'NEW', 'v')").run()],
  ])('is returned as changed when %s changed during the 5 seconds', async (_name, change) => {
    const runId = blockedTask();
    const id = randomUUID();
    await hold(runId, undefined, 'operator', id);
    change();
    await send();
    expect(heldRow(id)).toEqual({ state: 'returned', reason: 'changed' });
    expect(taskOf(runId).status).toBe('pending_approval');
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([true, false])('is returned as already answered when the task screen decided first (approved: %s)', async (approved) => {
    const runId = blockedTask();
    const id = randomUUID();
    const { detail } = await read(runId);
    await hold(runId, undefined, 'operator', id);
    await decideExecutionApproval(deps, {
      taskId: taskOf(runId).id, unitId: 2, approved, fingerprint: approved ? detail.fingerprint as string : undefined, answerId: null,
    }, { error: () => {}, warn: () => {} });
    await send();
    expect(heldRow(id)).toEqual({ state: 'returned', reason: 'already_answered' });
    expect(execute).toHaveBeenCalledTimes(approved ? 1 : 0);
  });

  it('is returned as changed when the request that waits is no longer the one that was seen', async () => {
    const runId = blockedTask('follow_up', { followUpBody: 'what was seen' });
    const id = randomUUID();
    await hold(runId, undefined, 'operator', id);
    db.prepare("UPDATE runs SET pending_follow_up_body = 'something else' WHERE id = ?").run(runId);
    await send();
    expect(heldRow(id)).toEqual({ state: 'returned', reason: 'changed' });
    expect(followUp).not.toHaveBeenCalled();
  });

  it('is returned when the same execution was denied and asked for again during the 5 seconds', async () => {
    const runId = blockedTask();
    const id = randomUUID();
    await hold(runId, undefined, 'operator', id);
    await denyAndAskAgain(runId);
    await send();
    expect(heldRow(id)).toEqual({ state: 'returned', reason: 'changed' });
    expect(taskOf(runId).status).toBe('pending_approval');
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(['the task screen', 'the list'])('does not take a later wait with an approval from %s that began on an earlier one', async (from) => {
    const runId = blockedTask();
    const { item, detail } = await read(runId);
    const fingerprint = detail.fingerprint as string;
    // The server is being asked what would run while the denial and the new request happen.
    const approval = from === 'the list'
      ? executionApprovalSource(deps).answer(String(runId), {
        rev: item.rev, answerId: randomUUID(), actor: PRINCIPALS.operator, answer: { action: 'approve', fingerprint },
      }).then(() => 'taken', (err: { code: string }) => err.code)
      : decideExecutionApproval(deps, { taskId: taskOf(runId).id, unitId: 2, approved: true, fingerprint, answerId: null }, { error: () => {}, warn: () => {} })
        .then((outcome) => outcome.status);
    await denyAndAskAgain(runId);
    expect(await approval).toBe(from === 'the list' ? 'already_answered' : 409);
    expect(taskOf(runId).status).toBe('pending_approval');
    expect(execute).not.toHaveBeenCalled();
  });

  it('says the server could not be asked in fixed words, and keeps what it said to the log', async () => {
    const runId = blockedTask();
    db.prepare('UPDATE tasks SET base_branch = NULL WHERE project_id = 1').run();
    db.prepare('UPDATE project_servers SET branch = NULL WHERE project_id = 1').run();
    db.prepare("UPDATE projects SET default_branch = '' WHERE id = 1").run();
    const raw = 'connect ECONNREFUSED 192.0.2.7 with /home/someone/.ssh/id_ed25519';
    deps.transportFactory = { getTransport: () => ({ run: async () => { throw new Error(raw); } }) } as never;
    const warn = vi.fn();
    deps.warn = warn;
    await restartHub();

    const detail = await detailOf(runId);
    expect(detail.json().detail).toEqual({ code: 'server_unreachable', error: 'The server could not be asked what would run' });
    const id = randomUUID();
    await hold(runId, { action: 'approve', fingerprint: 'unread' }, 'operator', id);
    await send();
    expect(heldRow(id)).toEqual({ state: 'returned', reason: 'server_unreachable' });
    expect(JSON.stringify(service.list())).not.toContain('192.0.2.7');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(raw));
  });

  it.each([true, false])('says the cleanup of a denied restore is pending when it throws (subthreads: %s)', async (children) => {
    deps.threadArchiveService.hasActiveChildren = () => children;
    deps.threadArchiveService.archive = vi.fn(async () => { throw new Error('connect ECONNREFUSED 192.0.2.7'); });
    const runId = blockedTask('restore');
    const id = randomUUID();
    await hold(runId, { action: 'deny' }, 'operator', id);
    await send();
    expect(heldRow(id)).toEqual({ state: 'returned', reason: 'cleanup_pending' });
    expect(JSON.stringify(service.list())).not.toContain('192.0.2.7');
    expect(audit()).toEqual([{ class: 'operator', id: null, event: 'execution.denied' }]);
  });

  it('puts a denied restore away when the hub was cut off before it had', async () => {
    deps.threadArchiveService.hasActiveChildren = () => true;
    const archive = vi.fn(async (taskId: number) => taskRepo.updateStatus(taskRepo.currentRun(taskId), 'archived' as TaskStatus));
    archive.mockImplementationOnce(async () => {
      // Nothing of this run of the hub is written after this.
      service.stop();
      throw new Error('cut off');
    });
    deps.threadArchiveService.archive = archive as never;
    const runId = blockedTask('restore');
    const id = randomUUID();
    await hold(runId, { action: 'deny' }, 'operator', id);
    await send();
    expect(heldRow(id).state).toBe('sending');
    expect(taskOf(runId).status).toBe('failed');
    await restartHub();
    await clock.advance(0);
    expect(heldRow(id).state).toBe('sent');
    expect(taskOf(runId).status).toBe('archived');
    expect(archive).toHaveBeenCalledTimes(2);
    expect(restore).not.toHaveBeenCalled();
  });

  it('puts nothing away when a denial of an execution is sent again', async () => {
    const runId = blockedTask();
    const answerId = randomUUID();
    const { item } = await read(runId);
    const source = executionApprovalSource(deps);
    const input = { rev: item.rev, answerId, actor: PRINCIPALS.operator, answer: { action: 'deny' as const } };
    await source.answer(String(runId), input);
    await source.answer(String(runId), input);
    expect(taskOf(runId).status).toBe('failed');
    expect(deps.threadArchiveService.archive).not.toHaveBeenCalled();
  });

  it.each([
    ['execute', 'failed'],
    ['restore', 'archived'],
  ] as const)('leaves a denied %s as %s', async (operation, status) => {
    const runId = blockedTask(operation);
    await hold(runId, { action: 'deny' });
    await send();
    expect(taskOf(runId).status).toBe(status);
    expect(execute).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });

  it('starts an approved restore once, and then has nothing left to show', async () => {
    const runId = blockedTask('restore');
    await hold(runId);
    await send();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(deps.threadArchiveService.conversationsReopened).toHaveBeenCalledWith(taskOf(runId).id);
    expect(waiting.list().items).toEqual([]);
    expect((await read(runId)).detail).toMatchObject({ code: 'not_pending' });
  });

  it('takes the same answer once more without effect after a later run took the place of the one decided', async () => {
    const runId = blockedTask();
    const answerId = randomUUID();
    const { item, detail } = await read(runId);
    const source = executionApprovalSource(deps);
    const input = {
      rev: item.rev, answerId, actor: PRINCIPALS.operator, answer: { action: 'approve' as const, fingerprint: detail.fingerprint as string },
    };
    await source.answer(String(runId), input);
    const taskId = taskOf(runId).id;
    // The decided run is started and ends, so that the next start makes a run of its own.
    taskRepo.startRun(taskId, { unitId: 2, serverName: 'srv' });
    taskRepo.updateStatus(taskRepo.currentRun(taskId), 'failed' as TaskStatus);
    expect(taskRepo.startRun(taskId, { unitId: 2, serverName: 'srv' }).runId).not.toBe(runId);

    await expect(source.answer(String(runId), input)).resolves.toBeUndefined();
    await expect(source.answer(String(runId), { ...input, answerId: randomUUID() })).rejects.toMatchObject({ code: 'already_answered' });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['before the approval was written', 'before'],
    ['right after the approval was written', 'after'],
  ] as const)('starts once when the hub was cut off %s', async (_name, point) => {
    const runId = blockedTask();
    const id = randomUUID();
    await hold(runId, undefined, 'operator', id);
    const consume = taskRepo.consumePendingApproval.bind(taskRepo);
    const cut = vi.spyOn(taskRepo, 'consumePendingApproval').mockImplementationOnce((run, fields) => {
      if (point === 'after') consume(run, fields);
      // Nothing of this run of the hub is written after this.
      service.stop();
      throw new Error('cut off');
    });
    await send();
    expect(heldRow(id).state).toBe('sending');
    cut.mockRestore();
    await restartHub();
    await clock.advance(0);
    expect(heldRow(id).state).toBe('sent');
    // Cut off after the write, the start had not been asked for: it stays open, as the recovery of an approval leaves it.
    expect(execute).toHaveBeenCalledTimes(point === 'before' ? 1 : 0);
    expect(taskOf(runId).status).toBe('open');
  });

  it('does not take a run that waits again for one that was already decided by the same ID', async () => {
    const runId = blockedTask();
    const answerId = randomUUID();
    const { detail } = await read(runId);
    const params = { taskId: taskOf(runId).id, unitId: 2, approved: true, fingerprint: detail.fingerprint as string, answerId };
    const log = { error: () => {}, warn: () => {} };
    expect((await decideExecutionApproval(deps, params, log)).status).toBe(200);
    expect((await decideExecutionApproval(deps, params, log)).status).toBe(200);
    expect(execute).toHaveBeenCalledTimes(1);
    block(taskOf(runId).id, 'execute', 'open' as TaskStatus);
    expect((await decideExecutionApproval(deps, { ...params, fingerprint: 'stale' }, log)).status).toBe(409);
    expect(taskOf(runId).status).toBe('pending_approval');
  });
});

describe('who may decide', () => {
  it.each(['task', 'session', 'reader'])('%s can neither read, hold nor take back', async (who) => {
    const runId = blockedTask();
    const { item } = await read(runId);
    const id = randomUUID();
    await hold(runId, { action: 'deny' }, 'operator', id);
    const statuses = await Promise.all([
      app.inject({ method: 'GET', url: '/api/waiting-items', headers: { 'x-who': who } }),
      detailOf(runId, who),
      app.inject({
        method: 'POST', url: '/api/held-answers', headers: { 'x-who': who },
        payload: { id: randomUUID(), source: 'execution_approval', itemId: String(runId), rev: item.rev, openedDetail: true, answer: { action: 'deny' } },
      }),
      app.inject({ method: 'POST', url: `/api/held-answers/${id}/cancel`, headers: { 'x-who': who } }),
    ]);
    expect(statuses.map((response) => response.statusCode)).toEqual([403, 403, 403, 403]);
    expect(db.prepare('SELECT count(*) AS n FROM held_answers').get()).toEqual({ n: 1 });
  });
});
