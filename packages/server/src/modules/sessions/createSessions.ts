import path from 'path';
import { hostPathFor } from '@azito/shared';
import { KeyedMutex } from '../../shared/keyedMutex';
import type { SqliteDatabase } from '../../shared/db/Database';
import type { HostEnv } from '../../shared/os/hostEnv';
import type { SecretFileGuard } from '../../shared/os/secretFileGuard';
import { SchtasksClient, rawRunnerOf } from '../../shared/os/taskScheduler/schtasks';
import { runCommandSpec, runHostOf } from '../../shared/exec/runCommandSpec';
import type { ResourceGuard } from '../servers/resources/ResourceGuard';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { CURRENT_GENERATION } from '../../shared/db/generation/generations';
import type { BlockedReason } from '../system/generation/ConfirmationGate';
import type { ActiveWorkSource } from '../system/generation/activeWork';
import { conversationWork, stopRunners } from './runningConversations';
import { readWindowsUserId } from '../system/windowsHubService';
import { processInspector } from './host/processInspect';
import { LocalRunnerHost, type LocalRunnerHostOptions, type RunnerTiming } from './host/LocalRunnerHost';
import type { CgroupProbe } from './host/posixLaunch';
import type { WindowsTaskEnv } from './host/windowsLaunch';
import { SessionRequests } from './requests/SessionRequests';
import { SqliteRequestRepository } from './requests/SqliteRequestRepository';
import { SessionDelivery } from './SessionDelivery';
import { SessionEvents, type SessionWaiting } from './SessionEvents';
import { SessionRunners } from './SessionRunners';
import { SessionService } from './SessionService';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';
import { StartLocationPolicy } from './StartLocationPolicy';
import { SessionError } from './Session';
import { AgentRunnerHost } from './host/AgentRunnerHost';
import { RunnerHosts } from './host/RunnerHosts';
import { readHubId } from './host/hubId';

/** How often a conversation whose runner is gone or silent, with a message unfinished, is looked at again. */
export const RECONCILE_INTERVAL_MS = 30_000;

export interface SessionsDeps {
  db: SqliteDatabase;
  dataDir: string;
  hostEnv: HostEnv;
  env: Record<string, string | undefined>;
  secretFileGuard: SecretFileGuard;
  /** The command that starts a runner, and the program that is Claude Code. */
  runnerCommand: string[];
  claudeCommand: string[];
  /** How to tell whether a restart of the hub would take a runner with it (systemd); null where it cannot. */
  cgroup: CgroupProbe | null;
  timing: RunnerTiming;
  reconcileIntervalMs: number;
  /** How many conversations may have a process at once. */
  maxRunners: number;
  /** Why nothing may be started or sent now (an upgrade not confirmed); null when it may. */
  blocked(): BlockedReason | null;
  configDir: string | null;
  serverRepo: IServerRepository;
  projectServerRepo: IProjectServerRepository;
  transportFactory: TransportFactory;
  worktreeServiceFactory: WorktreeServiceFactory;
  resourceGuard: ResourceGuard;
  transcriptSourceProvider: TranscriptSourceProvider;
  taskBelongsTo(taskId: number, projectId: number): boolean;
  notify(sessionId: number): void;
  /** A question or permission request started waiting for the user (a push notification goes out). */
  waiting(event: SessionWaiting): void;
  warn(message: string): void;
}

export interface Sessions {
  service: SessionService;
  events: SessionEvents;
  requests: SessionRequests;
  /** Picks up the conversations after a start of the hub, and keeps looking at the unfinished ones. */
  recover(): Promise<void>;
  stop(): void;
  /** What `azito rollback` asks of the conversations (the command builds its own from the same parts). */
  runningWork: ActiveWorkSource;
  stopRunners(): Promise<void>;
}

export function createSessions(deps: SessionsDeps): Sessions {
  const sessions = new SqliteSessionRepository(deps.db);
  const turns = new SqliteTurnRepository(deps.db);
  const local = new LocalRunnerHost(hostOptions(deps, (id) => sessions.conversationIds(id)));
  const host = createRunnerHosts(deps, local, sessions);
  const locations = new StartLocationPolicy(deps);
  const requests = new SessionRequests(new SqliteRequestRepository(deps.db));
  const events = new SessionEvents(deps.notify);
  const changed = (id: number): void => {
    const session = sessions.find(id);
    if (session) {
      const { projectId, serverName, title } = session;
      for (const { kind } of requests.takeUnannounced(id)) deps.waiting({ sessionId: id, projectId, serverName, title, kind });
    }
    events.changed(id);
  };
  const runners = new SessionRunners({
    host, sessions, turns, locations, resourceGuard: deps.resourceGuard, requests, maxRunners: deps.maxRunners, warn: deps.warn, blocked: deps.blocked,
    conversationExists: async (server, session) => {
      // Claude Code has not been run there yet: it has no conversations, and makes its folder when it starts.
      const files = deps.transportFactory.getTransport(server).files();
      const home = await deps.transportFactory.hostHomeDir(server);
      if ((await files.stat(session.configDir ?? hostPathFor(files.platform).join(home, '.claude'))) === null) return false;
      const source = deps.transcriptSourceProvider.forServer(server, session.configDir)?.find((s) => s.agentType === 'claude');
      if (!source?.sessionExists) throw new Error(`The conversation files of ${server.name} cannot be read`);
      return source.sessionExists(session.harnessSessionId);
    },
  });
  const delivery = new SessionDelivery({ host, runners, sessions, turns, requests, mutex: new KeyedMutex(), changed, warn: deps.warn });
  const service = new SessionService({
    sessions, turns, requests, runners, delivery, host, locations, configDir: deps.configDir, taskBelongsTo: deps.taskBelongsTo, changed,
  });
  const reconcile = (id: number): Promise<void> => delivery.reconcile(id).catch((err: unknown) => {
    deps.warn(`[sessions] conversation ${id} could not be picked up: ${err instanceof Error ? err.message : String(err)}`);
  });
  runners.listen({
    changed,
    partial: (id, data) => events.partial(id, data),
    lost: (id) => void reconcile(id),
    resume: (id) => void reconcile(id),
    ifFree: (id, work) => delivery.ifFree(id, work),
  });
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  return {
    service,
    events,
    requests,
    recover: async () => {
      // Files of conversations that are gone (removed with their project) or archived.
      for (const id of await host.storedSessionIds()) {
        const session = sessions.find(id);
        if (session && !session.archivedAt) continue;
        // Never while a process is still there, or while that cannot be told: looked at again at the next start.
        try {
          await host.stop(id);
          if (await runners.waitUntilGone(id)) await host.remove(id);
        } catch (err) {
          deps.warn(`[sessions] conversation ${id}: its files are kept, its process could not be checked: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const open = sessions.list({ archived: false });
      for (const session of open) await reconcile(session.id);
      // The hub may be going down already (recovering waits on the hosts).
      if (stopped || timer) return;
      timer = setInterval(() => {
        if (runners.isBlocked) return;
        for (const session of sessions.list({ archived: false })) {
          // A connected runner needs only the answers held back while the gate was closed.
          if (runners.get(session.id)) {
            runners.flushAnswers(session.id);
            if (turns.undelivered(session.id).length > 0) void reconcile(session.id);
            continue;
          }
          if (turns.unfinished(session.id).length > 0 || requests.hasWaiting(session.id)) void reconcile(session.id);
        }
      }, deps.reconcileIntervalMs);
      timer.unref();
    },
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
      runners.close();
    },
    // A rollback looks at the runners of this machine (and at every unfinished message); those of agent servers follow.
    runningWork: conversationWork(deps.db, local),
    stopRunners: () => stopRunners(local),
  };
}

/** The host of each conversation: this machine's, or the agent server's it is on. */
function createRunnerHosts(deps: SessionsDeps, local: LocalRunnerHost, sessions: SqliteSessionRepository): RunnerHosts {
  const hubId = readHubId(deps.dataDir);
  const agentOf = (serverName: string): ServerConfig | null => {
    const server = deps.serverRepo.findByName(serverName);
    if (!server) throw new SessionError(404, 'server_not_found', `Server not found: ${serverName}`);
    return server.type === 'agent' ? server : null;
  };
  return new RunnerHosts({
    local,
    of: (sessionId) => {
      const session = sessions.find(sessionId);
      const server = session ? agentOf(session.serverName) : null;
      if (!server) return local;
      return new AgentRunnerHost({
        serverName: server.name,
        agent: deps.transportFactory.getAgentTransport(server),
        hubId,
        dbGeneration: CURRENT_GENERATION,
        timing: deps.timing,
        conversationIds: (id) => sessions.conversationIds(id),
      });
    },
    remoteSessionIds: () => sessions.list({ archived: false })
      .filter((s) => s.runnerInstance > 0 && deps.serverRepo.findByName(s.serverName)?.type === 'agent')
      .map((s) => s.id),
  });
}

function hostOptions(deps: SessionsDeps, conversationIds: (sessionId: number) => string[]): LocalRunnerHostOptions {
  const { hostEnv } = deps;
  const local = deps.serverRepo.findAll().find((s) => s.type === 'local');
  return {
    root: path.join(deps.dataDir, 'sessions'),
    dbGeneration: CURRENT_GENERATION,
    conversationIds,
    inspect: processInspector(hostEnv.platform, process.getuid?.() ?? 0, (spec) => runCommandSpec(spec, runHostOf(hostEnv))),
    platform: hostEnv.platform,
    uid: process.getuid?.() ?? 0,
    env: deps.env,
    guard: deps.secretFileGuard,
    runnerCommand: deps.runnerCommand,
    claudeCommand: deps.claudeCommand,
    listProcesses: async () => {
      if (!local) throw new Error('No local server is registered');
      return deps.transportFactory.getTransport(local).listProcesses();
    },
    timing: deps.timing,
    ...(deps.cgroup ? { cgroup: deps.cgroup } : {}),
    ...(hostEnv.platform === 'win32' ? { windows: windowsTaskEnv(hostEnv) } : {}),
  };
}

function windowsTaskEnv(hostEnv: HostEnv): WindowsTaskEnv {
  if (!hostEnv.systemRoot) throw new Error('SystemRoot is not set');
  const run = (spec: Parameters<typeof runCommandSpec>[0]) => runCommandSpec(spec, runHostOf(hostEnv));
  return {
    client: new SchtasksClient(rawRunnerOf((spec) => runCommandSpec(spec, { ...runHostOf(hostEnv), rawOutput: true })), hostEnv),
    systemRoot: hostEnv.systemRoot,
    userId: () => readWindowsUserId(run, hostEnv.systemRoot!),
  };
}
