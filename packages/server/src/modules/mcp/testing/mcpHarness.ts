// The hub's MCP endpoint with the real parts: a database, a wiki repository, runner processes with a fake claude, the auth
// hook and the route. A conversation's key is taken from what its claude was started with.
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Response } from 'light-my-request';
import { registerAuthHook } from '../../../app/authHook';
import { AuditLogService } from '../../../shared/audit/AuditLogService';
import { SqliteAuditLogRepository } from '../../../shared/audit/AuditLogRepository';
import { KeyedMutex } from '../../../shared/keyedMutex';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { ActionDelivery } from '../../actions/ActionDelivery';
import { ActionService } from '../../actions/ActionService';
import { SqliteActionRepository } from '../../actions/SqliteActionRepository';
import { Conversations } from '../../messages/Conversations';
import { MessageService } from '../../messages/MessageService';
import { SqliteMessageRepository } from '../../messages/SqliteMessageRepository';
import { NotificationBus } from '../../notifications/NotificationBus';
import type { NotificationEvent } from '../../notifications/NotificationEvent';
import { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import { createSessions, type Sessions } from '../../sessions/createSessions';
import { SqliteSessionRepository } from '../../sessions/SqliteSessionRepository';
import { createFixture, destroyFixture, fakeLog, newConversation, openDb, sessionsDeps, until, type Fixture } from '../../sessions/testing/sessionHarness';
import { NO_CONVERSATIONS } from '../../tasks/testing/noConversations';
import { ConversationThreadTools } from '../../threads/ConversationThreadTools';
import { SqliteThreadNoteRepository } from '../../threads/notes/SqliteThreadNoteRepository';
import { ThreadNoteService } from '../../threads/notes/ThreadNoteService';
import { SqliteThreadReferenceRepository } from '../../threads/references/SqliteThreadReferenceRepository';
import { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { ThreadArchiveService } from '../../threads/ThreadArchiveService';
import { ThreadGate } from '../../threads/ThreadGate';
import { createWikiModule, type WikiModule } from '../../wiki/createWikiModule';
import { wikiGitRunner } from '../../wiki/WikiGit';
import { WikiFiles } from '../../wiki/WikiFiles';
import { StepReports } from '../../workflows/steps/runtime/StepReports';
import { SqliteStepSessionRepository } from '../../workflows/steps/runtime/SqliteStepSessionRepository';
import { SqliteStepsRunStore } from '../../workflows/steps/SqliteStepsRunStore';
import { createMcpModule, type McpModule } from '../createMcpModule';
import mcpRoutes from '../routes';

export const UI_TOKEN = 'a'.repeat(64);
const PROJECTS = [{ id: 1, createdAt: '2026-01-01 00:00:00' }, { id: 2, createdAt: '2026-01-02 00:00:00' }];

export const rpc = (method: string, params?: object, id = 1) => ({ jsonrpc: '2.0', id, method, ...(params && { params }) });

export interface McpHarness {
  fixture: Fixture;
  db: ReturnType<typeof openDb>;
  wiki: WikiModule;
  /** A test may put another hub part in its place. */
  sessions: Sessions;
  mcp: McpModule;
  app: FastifyInstance;
  logged: string[];
  events: NotificationEvent[];
  threadGate: ThreadGate;
  actions: ActionService;
  /** Not started: an answer reaches a conversation only by a tool that reads it. */
  delivery: ActionDelivery;
  /** Holds the next git command of the wiki until released, so that a write is in progress. */
  holdGit: Promise<void> | null;
  starts(): Array<{ start: string[]; key: string; pid: number }>;
  turnsDone(id: number, count: number): () => boolean;
  /** A conversation with a runner and a claude, and the key that claude was given. */
  running(options?: { forStep: boolean }): Promise<{ id: number; key: string }>;
  post(key: string, payload: unknown, headers?: Record<string, string>): Promise<Response>;
  tool(key: string, name: string, args: object): Promise<{ isError?: boolean; text: string }>;
  close(): Promise<void>;
}

export async function createMcpHarness(): Promise<McpHarness> {
  const fixture = createFixture();
  const db = openDb(fixture);
  db.prepare("INSERT INTO projects (id, name) VALUES (2, 'q')").run();
  const hostEnv = resolveCurrentHostEnv();
  const logged: string[] = [];
  const warn = (message: string) => { logged.push(message); };
  const harness = { fixture, db, logged, holdGit: null, events: [] } as unknown as McpHarness;
  const wiki = createWikiModule({
    db,
    files: new WikiFiles(path.join(fixture.dataDir, 'wiki')),
    run: async (spec) => {
      if (harness.holdGit && spec.args.includes('hash-object')) await harness.holdGit;
      return wikiGitRunner(hostEnv)(spec);
    },
    platform: hostEnv.platform,
    env: process.env,
    projects: { findAll: () => PROJECTS, findById: (id) => PROJECTS.find((p) => p.id === id) ?? null },
    log: { warn },
    changed: () => {},
  });
  await wiki.init();
  const messages = new MessageService({
    repo: new SqliteMessageRepository(db),
    conversations: new Conversations(db, 'linux'),
    nudge: () => {},
    listSessions: () => harness.sessions.service.list({ archived: false }),
  });

  const notificationBus = new NotificationBus();
  notificationBus.on((event) => harness.events.push(event));
  const threads = new SqliteThreadRepository(db);
  const threadGate = new ThreadGate(threads, new KeyedMutex());
  const archive = new ThreadArchiveService(threads, { holdsBatch: () => false, assertCloseable: () => {}, stopSteps: async () => [], close: async () => {}, reopen: () => {} }, NO_CONVERSATIONS, threadGate);
  const actions = new ActionService(new SqliteActionRepository(db), threads, () => {});
  const sessionRepo = new SqliteSessionRepository(db);
  const threadTools = new ConversationThreadTools({
    findSession: (id) => sessionRepo.find(id),
    servers: new SqliteServerRepository(db, null),
    threads,
    archive,
    actions,
    answers: { handOver: (id) => harness.delivery.handOver(id) },
    references: new SqliteThreadReferenceRepository(db),
    notes: new ThreadNoteService(new SqliteThreadNoteRepository(db), notificationBus),
    notificationBus,
  });

  const mcp = createMcpModule({
    db, wiki, messages, threads: threadTools,
    steps: new StepReports(new SqliteStepSessionRepository(db), new SqliteStepsRunStore(db)),
    serverRepo: new SqliteServerRepository(db, null),
    hubAddress: () => ({ url: 'http://127.0.0.1:1', host: '127.0.0.1' }),
    holdsRunner: (id) => harness.sessions.holdsRunner(id),
    isOpening: () => false,
    warn,
  });
  harness.sessions = createSessions({ ...sessionsDeps(fixture, db), tools: mcp.tools, warn });
  await harness.sessions.recover();
  harness.delivery = new ActionDelivery({
    actions,
    sessions: harness.sessions.service,
    isWaitingForUser: (id) => harness.sessions.requests.isWaitingForUser(id),
    isBlocked: () => false,
    warn,
  });
  const app = Fastify({ logger: { level: 'trace', stream: { write: (line: string) => { logged.push(line); } } } });
  registerAuthHook(app, {
    verifyUiToken: (header) => header === `Bearer ${UI_TOKEN}`,
    taskTokenRepo: { verify: () => false },
    clients: { authenticate: () => null },
    sessionKeys: mcp.keys,
    connections: {} as never,
    isMediaToken: () => false,
    isDevtoolsPath: () => false,
    auditLogService: new AuditLogService(new SqliteAuditLogRepository(db)),
    scopedAuthEnabled: false,
  });
  app.get('/api/projects', async () => []);
  await app.register(mcpRoutes, { protocol: mcp.protocol, keys: mcp.keys });

  const starts: McpHarness['starts'] = () => fakeLog(fixture).filter((entry) => entry.start) as ReturnType<McpHarness['starts']>;
  const turnsDone: McpHarness['turnsDone'] = (id, count) => () => harness.sessions.service.detail(id).turns.filter((t) => t.state === 'completed').length === count;
  const post: McpHarness['post'] = (key, payload, headers = {}) => app.inject({
    method: 'POST', url: '/api/mcp', headers: { authorization: `Bearer ${key}`, ...headers }, payload: payload as object,
  });
  return Object.assign(harness, {
    wiki, mcp, app, threadGate, actions, starts, turnsDone, post,
    running: async ({ forStep } = { forStep: false }) => {
      const id = await newConversation(harness.sessions, fixture);
      // Before it starts: the runner of a conversation that became a step's while it ran is ended, and its key with it.
      if (forStep) db.prepare('UPDATE sessions SET for_step = 1 WHERE id = ?').run(id);
      await harness.sessions.service.send(id, { id: crypto.randomUUID(), text: 'hello', kind: 'typed' });
      await until(turnsDone(id, 1), 'the first turn');
      return { id, key: starts().at(-1)!.key };
    },
    tool: async (key: string, name: string, args: object) => {
      const response = await post(key, rpc('tools/call', { name, arguments: args }));
      const answer = response.json() as { result?: { content: Array<{ text: string }>; isError?: boolean } };
      // A refusal of the request itself (a key that no longer holds, say) has no tool result.
      if (!answer.result) throw new Error(`${name} was not run: ${response.statusCode} ${response.body}`);
      return { isError: answer.result.isError, text: answer.result.content[0]!.text };
    },
    close: async () => {
      await app.close();
      harness.sessions.stop();
      await wiki.close();
      db.close();
      await destroyFixture(fixture);
    },
  });
}
