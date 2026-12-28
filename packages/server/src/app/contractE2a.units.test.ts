// What the unit, prompt and sidekick routes answered before they moved onto the contract (#773). The snapshot is from that code.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import unitsRoutes, { type UnitsRouteOptions } from '../modules/units/routes';
import phasePromptsRoutes, { type PhasePromptsRouteOptions } from '../modules/prompt/routes';
import sidekicksRoutes, { type SidekicksRouteOptions } from '../modules/sidekicks/routes';
import { SqliteUnitRepository } from '../modules/units/SqliteUnitRepository';
import { SqliteExecutionLogRepository } from '../modules/tasks/SqliteExecutionLogRepository';
import { SidekickPackageLoader } from '../modules/sidekicks/SidekickPackageLoader';
import { SidekickPackageService } from '../modules/sidekicks/SidekickPackageService';
import { UnitTypeLoader } from '../modules/sidekicks/UnitTypeLoader';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

const UNIT_TYPE = `name = "devops"
label = "DevOps"
description = "d"

[[phases]]
name = "planning"
label = "Planning"
tags = ["planning"]
questions = true
planApproval = true
defaultSidekick = "planning-default"
skillCommand = "/azt-plan"
stillWorkingLimit = 2
subagentRole = "review"
`;

let app: FastifyInstance;
let db: SqliteDatabase;
let root: string;
const execute = vi.fn(async () => {});
const followUp = vi.fn(async () => {});

beforeAll(async () => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'contract-units-')));
  const [builtin, user, types] = ['builtin', 'user', 'types'].map((name) => path.join(root, name));
  for (const dir of [path.join(builtin, 'planning-default'), user, types]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(builtin, 'planning-default', 'SKILL.md'), '---\nname: planning-default\ndescription: d\ntags: planning\nisDefault: true\n---\nplan {{sidekick.name}} {{task.title}}');
  fs.writeFileSync(path.join(types, 'devops.toml'), UNIT_TYPE);
  db = openDatabase(path.join(root, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
  const unitRepo = new SqliteUnitRepository(db);
  const logRepo = new SqliteExecutionLogRepository(db);
  const loader = new SidekickPackageLoader(builtin, user);
  const unitTypeLoader = new UnitTypeLoader(types, path.join(root, 'none'));
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = { class: 'operator' }; });
  await app.register(unitsRoutes, {
    unitRepo, logRepo, unitTypeLoader, sidekickLoader: loader,
    taskRepo: { findById: (id: number) => (id === 1 ? { id, status: 'open', projectId: 1 } : null) },
    executeTaskUseCase: { execute, followUp, stop: () => true, events: {} },
    projectServerRepo: { findByProject: () => [] }, projectRepo: {}, serverRepo: { findByName: () => null }, muxDriverRegistry: {},
    threadArchiveService: { whileActive: async (_id: number, work: () => Promise<unknown> | unknown) => work() },
  } as unknown as UnitsRouteOptions);
  unitRepo.create({ name: 'first', unitType: 'devops', systemPrompt: null, selfReviewMaxAttempts: 2, reviewSubagent: null, implementSubagent: null, phaseConfig: null, workerType: null, workerModel: null, workerExtraArgs: null, workerExecutionMode: 'tmux-pipe', workerRuntime: 'tui', sleepAfterPush: false });
  logRepo.append({ taskId: 1, runId: 0 }, 1, 'status_change', { status: 'x' });
  await app.register(phasePromptsRoutes, { sidekickLoader: loader, unitTypeLoader, renderSkillPromptUseCase: { render: async () => ({ phase: 'planning', prompt: 'p', nextPhase: null }) } } as unknown as PhasePromptsRouteOptions);
  await app.register(sidekicksRoutes, {
    sidekickService: new SidekickPackageService(loader, user), unitTypeLoader, scopedAuthEnabled: false,
    detailCondition: () => false, resolveAssignedSidekickNames: () => new Set<string>(),
    taskPromptVarsResolver: { resolve: () => ({}), resolveDir: async () => '/dir', resolveNode: async () => 'node' },
  } as unknown as SidekicksRouteOptions);
});
afterAll(async () => {
  await app.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const unit = {
  name: 'u', system_prompt: 's', self_review_max_attempts: 3, review_subagent: { enabled: true, provider: 'claude', model: 'opus' },
  phase_config: { planning: { sidekick: 'planning-default', enabled: true } }, worker_type: 'claude', worker_model: 'opus', worker_extra_args: '-x',
  worker_execution_mode: 'http-signal', worker_runtime: 'tui', sleep_after_push: 1, extra: 1,
};

const CALLS: Call[] = [
  // Listed before the creations: units made within one second have no defined order.
  ['GET', '/api/units?x=1'],
  ['POST', '/api/units', unit],
  ['POST', '/api/units', { name: 'bare' }],
  ['POST', '/api/units', {}],
  ['POST', '/api/units'],
  ['POST', '/api/units', { name: 'x', unit_type: 'nope' }],
  ['POST', '/api/units', { name: 'x', worker_model: 'a b' }],
  ['POST', '/api/units', { name: 'x', worker_runtime: 'z' }],
  ['POST', '/api/units', { name: 5, self_review_max_attempts: '3' }],
  ['GET', '/api/units/1'],
  ['GET', '/api/units/99'],
  ['GET', '/api/units/abc'],
  ['PUT', '/api/units/1', { name: '', system_prompt: null }],
  ['PUT', '/api/units/99', {}],
  ['PUT', '/api/units/1', { phase_config: { nope: {} } }],
  ['GET', '/api/units/1/logs'],
  ['GET', '/api/units/99/logs'],
  ['POST', '/api/units/1/execute', { taskId: 1, force: 'yes' }],
  ['POST', '/api/units/1/execute', {}],
  ['POST', '/api/units/99/execute', {}],
  ['POST', '/api/units/1/follow-up', { taskId: 1, comment: 'c', phaseNames: ['planning', 'zz'] }],
  ['POST', '/api/units/1/follow-up', { taskId: 1, comment: ' ' }],
  ['POST', '/api/units/1/follow-up', { comment: 'c' }],
  ['POST', '/api/units/1/stop'],
  ['POST', '/api/units/abc/stop', { taskId: 1 }],
  ['POST', '/api/units/1/approve-plan', { taskId: 1, approved: true }],
  ['POST', '/api/units/1/approve-plan', { taskId: 1 }],
  ['POST', '/api/units/1/approve-plan', {}],
  ['POST', '/api/units/99/approve-plan', {}],
  ['DELETE', '/api/units/2'],
  ['DELETE', '/api/units/99'],
  ['GET', '/api/phase-prompts'],
  ['GET', '/api/phase-prompts/planning'],
  ['GET', '/api/phase-prompts/nope'],
  ['GET', '/api/phase-prompts/planning?render=skill&task_id=1'],
  ['PUT', '/api/phase-prompts/planning', { anything: 1 }],
  ['POST', '/api/sidekicks', { name: 'mine', description: 'd', tags: ['a'], body: 'b', scripts: [{ filename: 'x.sh', content: 'c' }] }],
  ['POST', '/api/sidekicks', { name: 'mine', description: 'd' }],
  ['POST', '/api/sidekicks', { name: 'x' }],
  ['POST', '/api/sidekicks', []],
  ['POST', '/api/sidekicks', { name: 'y', description: 'd', tags: 'a' }],
  ['GET', '/api/sidekicks'],
  ['GET', '/api/sidekicks/mine'],
  ['GET', '/api/sidekicks/mine?render=1'],
  ['GET', '/api/sidekicks/mine?render=1&task_id=1'],
  ['GET', '/api/sidekicks/mine?render=1&task_id=x'],
  ['GET', '/api/sidekicks/none'],
  ['PUT', '/api/sidekicks/mine', { description: 'e', isDefault: false }],
  ['PUT', '/api/sidekicks/mine', { isDefault: 'no' }],
  ['PUT', '/api/sidekicks/none', {}],
  ['PUT', '/api/sidekicks/mine'],
  ['DELETE', '/api/sidekicks/mine'],
  ['DELETE', '/api/sidekicks/mine'],
  ['DELETE', '/api/sidekicks/planning-default'],
  ['GET', '/api/unit-types'],
];

describe('unit, prompt and sidekick routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, CALLS, { [root]: '<root>' })).toMatchSnapshot();
  });

  // The answers are `{ ok: true }` whatever was passed on, so what was passed on is recorded too (from the calls above).
  it('passes the same arguments on', () => {
    expect({ execute: execute.mock.calls, followUp: followUp.mock.calls }).toMatchSnapshot();
  });

  it('treats unusual bodies the same', async () => {
    expect(await recordResponses(app, bodyVariants('POST', '/api/units'))).toMatchSnapshot();
  });
});
