/**
 * Carries out one workflow with real Claude Code conversations, on a throwaway database, and prints what became of each
 * step as JSON. For measuring: how often a step ends without `step_report`, and how long `claude` takes to start a turn of
 * its own after its background work ends. Not part of any bundle.
 *
 *   npx -w packages/server tsx scripts/try-steps.ts --folder <git repository> [--title <text>] [--description-file <file>]
 *     [--workflow dev-standard] [--workflows-dir <dir>] [--model <name>] [--permission-mode bypassPermissions]
 *     [--env-file <json of name to value, e.g. ANTHROPIC_BASE_URL>] [--claude <program>] [--out <file>]
 *
 * Use a repository that can be thrown away: the agents work in a worktree of it, and its steps may commit and push.
 * Steps that wait for a person's confirmation are approved. A question or a failure ends the trial.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseArgs } from 'util';
import Fastify from 'fastify';
import { PERMISSION_MODES, type PermissionMode } from '@azito/contract';
import { registerAuthHook } from '../src/app/authHook';
import { createStepExecution, DEFAULT_STEP_TIMING } from '../src/app/createStepExecution';
import { DEFAULT_BATCH_TIMING } from '../src/modules/workflows/batch/BatchCoordinator';
import { GitDiffService } from '../src/modules/git/GitDiffService';
import { AuditLogService } from '../src/shared/audit/AuditLogService';
import { SqliteAuditLogRepository } from '../src/shared/audit/AuditLogRepository';
import { WorktreeServiceFactory } from '../src/modules/git/WorktreeServiceFactory';
import { createMcpModule } from '../src/modules/mcp/createMcpModule';
import mcpRoutes from '../src/modules/mcp/routes';
import { Conversations } from '../src/modules/messages/Conversations';
import { MessageService } from '../src/modules/messages/MessageService';
import { SqliteMessageRepository } from '../src/modules/messages/SqliteMessageRepository';
import { ExecutionProfileService } from '../src/modules/profiles/ExecutionProfileService';
import { SqliteExecutionProfileRepository } from '../src/modules/profiles/SqliteExecutionProfileRepository';
import { SqliteProjectServerRepository } from '../src/modules/projects/SqliteProjectServerRepository';
import { loadPromptModules } from '../src/modules/prompt/PromptModuleLoader';
import { SqliteRunRepository } from '../src/modules/runs/SqliteRunRepository';
import type { ResourceGuard } from '../src/modules/servers/resources/ResourceGuard';
import { SqliteServerRepository } from '../src/modules/servers/SqliteServerRepository';
import { TransportFactory } from '../src/modules/servers/transport/TransportFactory';
import { createSessions, type Sessions } from '../src/modules/sessions/createSessions';
import { DEFAULT_RUNNER_TIMING } from '../src/modules/sessions/host/LocalRunnerHost';
import { runnerCommand } from '../src/modules/sessions/host/runnerEntry';
import type { ISessionTerminal } from '../src/modules/sessions/terminal/ISessionTerminal';
import { SidekickPackageLoader } from '../src/modules/sidekicks/SidekickPackageLoader';
import { SqliteTaskRepository } from '../src/modules/tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../src/modules/tasks/tokens/SqliteTaskTokenRepository';
import { TRANSCRIPT_SOURCES } from '../src/modules/transcripts/sources/registry';
import { HostTranscriptSourceProvider } from '../src/modules/transcripts/sources/TranscriptSourceProvider';
import { createWikiModule } from '../src/modules/wiki/createWikiModule';
import { WikiFiles } from '../src/modules/wiki/WikiFiles';
import { wikiGitRunner } from '../src/modules/wiki/WikiGit';
import { SqliteWindowRepository } from '../src/modules/windows/SqliteWindowRepository';
import { ThreadConversations } from '../src/modules/threads/ThreadConversations';
import { buildRunSnapshot } from '../src/modules/workflows/snapshot/buildRunSnapshot';
import { hashRunSnapshot } from '../src/modules/workflows/snapshot/fingerprint';
import type { RunTarget } from '../src/modules/workflows/snapshot/RunSnapshotContent';
import { SqliteStepsRunStore } from '../src/modules/workflows/steps/SqliteStepsRunStore';
import { StepReports } from '../src/modules/workflows/steps/runtime/StepReports';
import { SqliteStepSessionRepository } from '../src/modules/workflows/steps/runtime/SqliteStepSessionRepository';
import { WorkflowLoader } from '../src/modules/workflows/WorkflowLoader';
import { resolveBuiltinWorkflowsDir } from '../src/shared/dataDir';
import { openDatabase, type SqliteDatabase } from '../src/shared/db/Database';
import { KeyedMutex } from '../src/shared/keyedMutex';
import { resolveCurrentHostEnv } from '../src/shared/os/hostEnv';
import { createSecretFileGuard } from '../src/shared/os/secretFileGuard';
import { TaskTempFiles } from '../src/shared/os/taskTempFiles';

const DEFAULT_PROFILE = 'try';
const POLL_MS = 500;

const { values: options } = parseArgs({
  options: {
    folder: { type: 'string' },
    title: { type: 'string', default: 'Trial' },
    'description-file': { type: 'string' },
    workflow: { type: 'string', default: 'dev-standard' },
    'workflows-dir': { type: 'string' },
    model: { type: 'string' },
    'permission-mode': { type: 'string', default: 'bypassPermissions' },
    'env-file': { type: 'string' },
    claude: { type: 'string', default: 'claude' },
    out: { type: 'string' },
  },
});

function permissionModeOf(value: string): PermissionMode {
  const mode = PERMISSION_MODES.find((known) => known === value);
  if (!mode) throw new Error(`--permission-mode is one of ${PERMISSION_MODES.join(', ')}`);
  return mode;
}

/** The environment given to `claude`: a JSON object of strings. */
function readEnvFile(file: string): Record<string, string> {
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || Object.values(parsed).some((value) => typeof value !== 'string')) {
    throw new Error(`${file} is not a JSON object of strings`);
  }
  return parsed as Record<string, string>;
}

/** The hub's conversations and its MCP endpoint (where `step_report` arrives), on a throwaway data folder. */
async function startHub(db: SqliteDatabase, dataDir: string, claudeEnv: Record<string, string>) {
  const hostEnv = resolveCurrentHostEnv();
  const guard = createSecretFileGuard(hostEnv.platform, process.env);
  const serverRepo = new SqliteServerRepository(db, null);
  const transportFactory = new TransportFactory('http://127.0.0.1:0', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), null as never);
  const warn = (message: string): void => console.error(message);
  let sessions: Sessions;
  let url = '';
  const wiki = createWikiModule({
    db, files: new WikiFiles(path.join(dataDir, 'wiki')), run: wikiGitRunner(hostEnv), platform: hostEnv.platform, env: process.env,
    projects: { findAll: () => [], findById: () => null }, log: { warn }, changed: () => {},
  });
  await wiki.init();
  const messages = new MessageService({
    repo: new SqliteMessageRepository(db), conversations: new Conversations(db), nudge: () => {},
    listSessions: () => sessions.service.list({ archived: false }),
  });
  // Every conversation of a trial is a step's, which is given no thread tool.
  const noThreadTool = (): never => { throw new Error('A trial has no thread tools'); };
  const mcp = createMcpModule({
    db, wiki, messages, serverRepo, warn,
    threads: { isOffered: () => false, act: noThreadTool, addReference: noThreadTool, updateNote: noThreadTool, createSubthread: noThreadTool },
    steps: new StepReports(new SqliteStepSessionRepository(db), new SqliteStepsRunStore(db)),
    hubAddress: () => ({ url, host: '127.0.0.1' }),
    holdsRunner: (id) => sessions.holdsRunner(id),
    isOpening: () => false,
  });
  const noTerminal = async (): Promise<never> => { throw new Error('A trial has no terminal'); };
  const terminal: ISessionTerminal = { open: noTerminal, locate: noTerminal, exists: noTerminal, mayStillBeOpen: noTerminal, find: noTerminal, inspect: noTerminal, end: noTerminal, close: noTerminal };
  sessions = createSessions({
    db, dataDir, hostEnv, env: process.env, secretFileGuard: guard,
    runnerCommand: runnerCommand(null), claudeCommand: [options.claude],
    mutex: new KeyedMutex(), serverLock: new KeyedMutex(), terminal: () => terminal, cgroup: null,
    timing: DEFAULT_RUNNER_TIMING, reconcileIntervalMs: 5_000, maxChatsOf: () => null, publicHubEndpoint: null,
    harnessPrefix: '', blocked: () => null, configDir: null, serverRepo,
    projectServerRepo: new SqliteProjectServerRepository(db), transportFactory, worktreeServiceFactory: new WorktreeServiceFactory(),
    resourceGuard: { check: async () => ({ ok: true, skipped: null }) } as unknown as ResourceGuard,
    transcriptSourceProvider: new HostTranscriptSourceProvider(TRANSCRIPT_SOURCES, transportFactory),
    windows: new SqliteWindowRepository(db), cliStarts: { settle: async () => true },
    threads: new ThreadConversations(db), assertProjectOpen: () => {}, folders: { assertStays: () => {} }, threadChanged: () => {}, hasPendingQuestion: () => false, appControlBlocksMisao: async () => false, composeReferences: (text) => ({ text }), answerContinued: () => {}, notify: () => {}, tools: mcp.tools, claudeEnv: () => claudeEnv, waiting: () => {}, warn,
  });
  const app = Fastify();
  registerAuthHook(app, {
    verifyUiToken: () => false,
    taskTokenRepo: { verify: () => false },
    clients: { authenticate: () => null },
    sessionKeys: mcp.keys,
    connections: {} as never,
    isMediaToken: () => false,
    isDevtoolsPath: () => false,
    auditLogService: new AuditLogService(new SqliteAuditLogRepository(db)),
    scopedAuthEnabled: false,
  });
  await app.register(mcpRoutes, { protocol: mcp.protocol, keys: mcp.keys });
  url = await app.listen({ host: '127.0.0.1', port: 0 });
  await sessions.recover();
  const close = async (): Promise<void> => {
    await sessions.stopRunners();
    await sessions.stop();
    await app.close();
    await wiki.close();
  };
  return { sessions, serverRepo, transportFactory, warn, close };
}

/** A project of the folder and a task with one `steps` run holding the snapshot of the workflow. */
function makeRun(db: SqliteDatabase, folder: string) {
  const projectId = Number(db.prepare("INSERT INTO projects (name) VALUES ('try')").run().lastInsertRowid);
  new SqliteProjectServerRepository(db).upsert({
    projectId, serverName: 'local', workingDirectory: folder, tmuxSession: 'try', branch: null, inputPolicy: 'deny',
    distributeCode: false, distributionRepositoryId: null,
  });
  const description = options['description-file'] ? fs.readFileSync(options['description-file'], 'utf8') : '';
  const base = execFileSync('git', ['-C', folder, 'branch', '--show-current'], { encoding: 'utf8' }).trim();
  const taskId = Number(db.prepare('INSERT INTO tasks (project_id, title, description) VALUES (?, ?, ?)')
    .run(projectId, options.title, description).lastInsertRowid);
  const target: RunTarget = {
    server: {
      name: 'local', workingDirectory: folder, branch: base, type: 'local', host: null, agentPort: null, sshHost: null,
      isolationIntent: false, distributeCode: false, distributionRepositoryId: null,
    },
    branches: { base, target: '', work: '' },
    task: { title: options.title, description, workingDirectory: null, skipPr: true, selfReviewMaxAttempts: null },
    project: { sidekickPrompt: null },
    repository: null,
    secrets: { namesDigest: '0'.repeat(64) },
  };

  const loader = new WorkflowLoader({ builtin: resolveBuiltinWorkflowsDir(), global: options['workflows-dir'] ?? path.join(folder, '.none') });
  const lookup = loader.get(options.workflow, projectId);
  const profiles = new ExecutionProfileService(new SqliteExecutionProfileRepository(db));
  const named = lookup.kind === 'found' ? lookup.loaded.workflow.steps.flatMap((step) => step.profiles ?? []) : [];
  for (const name of new Set([DEFAULT_PROFILE, ...named])) {
    profiles.create({
      name, label: name, harness: 'claude', model: options.model ?? null, effort: null,
      permissionMode: permissionModeOf(options['permission-mode']),
    });
  }
  const skills = new SidekickPackageLoader();
  const modules: Record<string, string> = { ...loadPromptModules() };
  const built = buildRunSnapshot({ workflowName: options.workflow, projectId, defaultProfile: DEFAULT_PROFILE, target }, {
    workflow: (name, project) => loader.get(name, project ?? undefined),
    profile: (name) => profiles.list().find((profile) => profile.name === name) ?? null,
    skill: (name) => {
      const found = skills.findByName(name);
      return found ? { kind: 'found', layer: found.layer, body: found.body, dir: found.dir } : { kind: 'not_found' };
    },
    module: (name) => (Object.hasOwn(modules, name) ? modules[name] : null),
  });
  if (!built.ok) throw new Error(built.problems.map((problem) => problem.message).join('\n'));

  const run = new SqliteRunRepository(db).current(taskId);
  db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', ?, ?)")
    .run(run.runId, JSON.stringify(built.snapshot), hashRunSnapshot(built.snapshot));
  db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
  return { run, projectId };
}

interface StepRecord {
  id: number;
  stepId: string;
  lane: number;
  attempt: number;
  state: string;
  reason: string | null;
  note: string | null;
  summary: string | null;
  askedAgain: number;
  sessionId: number | null;
  commandId: string | null;
}

/** The time from the end of a conversation's background work to the turn `claude` starts by itself. */
function measureOwnTurns(sessions: Sessions, rows: () => StepRecord[]): number[] {
  const gaps: number[] = [];
  const seen = new Map<number, { background: boolean; working: boolean; endedAt: number | null }>();
  sessions.events.subscribe((sessionId) => {
    const commandId = rows().filter((row) => row.sessionId === sessionId).at(-1)?.commandId;
    if (!commandId) return;
    const { background, working } = sessions.service.progress(sessionId, commandId);
    const before = seen.get(sessionId) ?? { background: false, working: false, endedAt: null };
    let { endedAt } = before;
    if (before.background && !background && !working) endedAt = Date.now();
    if (endedAt !== null && working && !before.working) {
      gaps.push(Date.now() - endedAt);
      endedAt = null;
    }
    seen.set(sessionId, { background, working, endedAt });
  });
  return gaps;
}

async function main(): Promise<void> {
  if (!options.folder) throw new Error('--folder <git repository> is needed');
  const folder = fs.realpathSync(options.folder);
  const claudeEnv = options['env-file'] ? readEnvFile(options['env-file']) : {};
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-try-steps-'));
  const db = openDatabase(path.join(dataDir, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  const { run, projectId } = makeRun(db, folder);
  const hub = await startHub(db, dataDir, claudeEnv);
  await hub.sessions.service.trust(projectId, 'local', folder);
  const rows = (): StepRecord[] => db.prepare(`SELECT id, step_id AS stepId, lane, attempt, state, reason, note, summary,
    asked_again AS askedAgain, session_id AS sessionId, command_id AS commandId FROM run_steps ORDER BY id`).all() as StepRecord[];
  const gaps = measureOwnTurns(hub.sessions, rows);
  const execution = createStepExecution({
    pullRequests: { projectRepo: { findRepositoryById: () => null, findById: () => null }, gitProvider: { findPullRequestByBranch: async () => null, createPullRequest: async () => { throw new Error('unused'); }, getBranchHeadSha: async () => null, getDefaultBranch: async () => 'main', updatePullRequestBody: async () => {}, hasCredential: () => false } },
    folders: { assertStays: () => {} },
    // No workflow here has a `threads` step.
    batch: { merge: {} as never, gate: {} as never, starter: () => ({}) as never, timing: DEFAULT_BATCH_TIMING },
    db,
    sessions: hub.sessions,
    taskRepo: new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db)),
    serverRepo: hub.serverRepo,
    transportFactory: hub.transportFactory,
    worktreeServiceFactory: new WorktreeServiceFactory(),
    git: new GitDiffService(hub.transportFactory),
    hubGitIdentity: null,
    localHomes: { claudeConfigDir: null, codexHome: null },
    contentExtractor: { generateSlug: async () => 'try' } as never,
    dataDir,
    warn: hub.warn,
    timing: DEFAULT_STEP_TIMING,
    changed: () => {},
  });
  const status = (): string => (db.prepare('SELECT status FROM runs WHERE id = ?').get(run.runId) as { status: string }).status;
  try {
    await execution.runner.begin(run);
    while (['running', 'phase_review', 'open'].includes(status())) {
      const waiting = rows().filter((row) => row.state === 'confirm');
      if (status() === 'phase_review') {
        // A step that did not succeed is what the trial is after: it is reported, not approved.
        if (waiting.length === 0 || waiting.some((row) => row.reason !== null)) break;
        const [first] = waiting;
        const rowIds = waiting.filter((row) => row.stepId === first.stepId && row.attempt === first.attempt).map((row) => row.id);
        await execution.runner.confirm(run, { stepId: first.stepId, attempt: first.attempt, rowIds }, { type: 'approve' });
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    const steps = rows().map(({ commandId: _commandId, ...row }) => ({ ...row, askedAgain: row.askedAgain === 1 }));
    const result = JSON.stringify({ workflow: options.workflow, status: status(), dataDir, ownTurnStartMs: gaps, steps }, null, 2);
    if (options.out) fs.writeFileSync(options.out, `${result}\n`);
    else console.log(result);
  } finally {
    execution.close();
    await hub.close();
    db.close();
  }
}

void main().then(() => process.exit(0), (err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
