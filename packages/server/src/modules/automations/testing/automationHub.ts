// The automations' parts and routes over the workflow start harness, as `wiring.ts` puts them together.
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import { projectFolderRefusal } from '../../../app/projectFolderRefusal';
import { attach, execution, fixture, gate, harness, profiles, runs, threads } from '../../../app/testing/workflowStartHarness';
import { OPERATOR_PRINCIPAL, type Principal } from '../../../shared/auth/Principal';
import { WorktreeServiceFactory } from '../../git/WorktreeServiceFactory';
import { SqliteProjectRepository } from '../../projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../../projects/SqliteProjectServerRepository';
import { SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import { StartLocationPolicy } from '../../sessions/StartLocationPolicy';
import { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { WorkflowLoader } from '../../workflows/WorkflowLoader';
import { AutomationPreview } from '../AutomationPreview';
import { AutomationService } from '../AutomationService';
import { AutomationTrial } from '../AutomationTrial';
import { IssueBaseline } from '../issues/enableBaseline';
import { SqliteAutomationIssueRepository } from '../issues/SqliteAutomationIssueRepository';
import automationRoutes from '../routes';
import { fireParts, type FireWorld } from './fireParts';
import { SqliteAutomationRepository } from '../SqliteAutomationRepository';

export interface AutomationHub {
  app: FastifyInstance;
  parts: ReturnType<typeof fireParts>;
  service: AutomationService;
  preview: AutomationPreview;
  sidekickLoader: SidekickPackageLoader;
}

export async function buildAutomationHub(world: FireWorld): Promise<AutomationHub> {
  const { db } = harness;
  const projectRepo = new SqliteProjectRepository(db, new SqliteWindowRepository(db));
  const projectServerRepo = new SqliteProjectServerRepository(db);
  const worktreeServiceFactory = new WorktreeServiceFactory();
  const workflowLoader = new WorkflowLoader({ builtin: path.join(fixture.root, 'workflows'), global: path.join(fixture.root, 'user-workflows') });
  const sidekickLoader = new SidekickPackageLoader(path.join(fixture.root, 'skills'), path.join(fixture.root, 'user-skills'));
  const gitProvider = world.provider;
  const auditLog = { record: (entry: unknown) => world.audited.push(entry) };
  const repo = new SqliteAutomationRepository(db);
  const sources = {
    repo, threads, runs, projectRepo, projectServerRepo, serverRepo: harness.serverRepo, projectSecretRepo: { findByProject: () => [] },
    folderRefusal: projectFolderRefusal(new StartLocationPolicy({
      serverRepo: harness.serverRepo, projectServerRepo, transportFactory: harness.transportFactory, worktreeServiceFactory,
    }), new SqliteSessionRepository(db)),
    transportFactory: harness.transportFactory, worktreeServiceFactory, workflowLoader, profiles, sidekickLoader, gitProvider, auditLog,
  };
  const baseline = new IssueBaseline({
    reader: world.provider, projectRepo, issues: new SqliteAutomationIssueRepository(db), warn: (message) => { world.warnings.push(message); },
  });
  const preview = new AutomationPreview({ ...sources, baseline });
  const parts = fireParts(world, preview);
  const service = new AutomationService({
    repo, fires: parts.fires, runner: parts.runner, cleanup: parts.cleanup, threads, gate, projectRepo, workflowLoader, gitProvider, auditLog,
    notificationBus: { emit: (event) => { world.events.push(event); } }, preview, issues: parts.issues, baseline, now: () => world.now,
  });
  const trial = new AutomationTrial({ ...sources, fires: parts.fires, runner: parts.runner, reader: world.provider, gate, now: () => world.now });
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    const header = request.headers['x-principal'];
    request.principal = typeof header === 'string' ? JSON.parse(header) as Principal : OPERATOR_PRINCIPAL;
  });
  await app.register(automationRoutes, { service, preview, trial });
  return { app, parts, service, preview, sidekickLoader };
}

/** A hub that stops and is started again on the same database. */
export async function restartAutomationHub(world: FireWorld, hub: AutomationHub): Promise<AutomationHub> {
  hub.parts.schedule.close();
  hub.parts.watch.close();
  hub.parts.runner.close();
  execution.close();
  await hub.app.close();
  attach();
  const next = await buildAutomationHub(world);
  await execution.recover();
  await next.parts.runner.recover();
  return next;
}
