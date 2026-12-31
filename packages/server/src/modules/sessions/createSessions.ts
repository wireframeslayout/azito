import path from 'path';
import { harnessReader } from '../../shared/sessionRunner/harness/harnessReaders';
import { KeyedMutex } from '../../shared/keyedMutex';
import { conversationFiles } from './conversationExists';
import { AdoptWindow } from './AdoptWindow';
import { SessionTranscript } from './SessionTranscript';
import { AttachmentFolders } from './attachmentFolders';
import { cliCertainty, unwrittenCertainty, type CliCertainty } from './unreportedConversation';
import type { IWindowRepository } from '../windows/Window';
import { claudeFolders } from './claudeFolder';
import type { HubEndpoint } from './ConversationTools';
import { reachHubFrom } from './remoteTools';
import type { SqliteDatabase } from '../../shared/db/Database';
import type { HostEnv } from '../../shared/os/hostEnv';
import type { SecretFileGuard } from '../../shared/os/secretFileGuard';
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
import { processInspector } from './host/processInspect';
import { windowsTaskEnv } from './host/windowsTaskEnv';
import { LocalRunnerHost, type LocalRunnerHostOptions, type RunnerTiming } from './host/LocalRunnerHost';
import type { CgroupProbe } from './host/posixLaunch';
import type { ConversationTools } from './ConversationTools';
import { SessionError } from './Session';
import { SessionRequests } from './requests/SessionRequests';
import { SqliteRequestRepository } from './requests/SqliteRequestRepository';
import { ForkPoints, forkRecords } from './forkPoint';
import { handoffRecords } from './handoffRecords';
import { SessionDelivery } from './SessionDelivery';
import { SessionForks } from './SessionForks';
import type { ThreadConversations } from '../threads/ThreadConversations';
import { SessionHandoff } from './SessionHandoff';
import type { ISessionTerminal } from './terminal/ISessionTerminal';
import { SessionPutAway } from './SessionPutAway';
import type { Session } from './Session';
import { SessionEvents, type SessionWaiting } from './SessionEvents';
import { SessionRunners } from './SessionRunners';
import { SessionService, type SessionServiceDeps } from './SessionService';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';
import { StartLocationPolicy } from './StartLocationPolicy';
import { RememberedLocations } from './RememberedLocations';
import { RunnerHosts } from './host/RunnerHosts';
import { onHubMoved, readHubId } from './host/hubId';
import { Reconnections } from './Reconnections';
import { ServerConversations } from './ServerConversations';
import { UnseenHandback, idsToLookFor } from './unseenHandback';
import { assertServerReady } from './serverReady';
import type { ConversationHarness } from './harness/ConversationHarness';
import { NEW_CONVERSATION_HARNESS, conversationHarness, processesOf } from './harness/conversationHarnesses';
import { agentHostOf, agentServerOf, remoteSessionIds, storedOn, type AgentHostsDeps } from './runnersEverywhere';
import { agentRecords } from './agentRecords';
import { HubStoppingError, stopGate, type StopGate } from './stopGate';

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
  /** What touches one conversation runs alone: shared with the gate other launches go through. */
  mutex: KeyedMutex;
  /** The terminal side of a conversation. */
  /** Built with the gate this hub's stop is looked at with: it writes to the database between its own questions. */
  terminal(gate: StopGate): ISessionTerminal;
  /** How to tell whether a restart of the hub would take a runner with it (systemd); null where it cannot. */
  cgroup: CgroupProbe | null;
  timing: RunnerTiming;
  reconcileIntervalMs: number;
  /** How many chats may run at once on a server; null = unlimited. */
  maxChatsOf(serverName: string): number | null;
  /** Where an agent server reaches the hub; null when the hub has no address another machine could use. */
  publicHubEndpoint: HubEndpoint | null;
  /** The lock the routes that remove or change a server take, by the server's name. */
  serverLock: KeyedMutex;
  /** The prefix the harness is installed under on the servers. */
  harnessPrefix: string;
  /** Why nothing may be started or sent now (an upgrade not confirmed); null when it may. */
  blocked(): BlockedReason | null;
  configDir: string | null;
  serverRepo: IServerRepository;
  projectServerRepo: IProjectServerRepository;
  transportFactory: TransportFactory;
  worktreeServiceFactory: WorktreeServiceFactory;
  resourceGuard: ResourceGuard;
  transcriptSourceProvider: TranscriptSourceProvider;
  windows: Pick<IWindowRepository, 'findAll' | 'findById' | 'findByServer' | 'findClaudeReports'>;
  /** A question the hub knows to be waiting in a terminal window. */
  hasPendingQuestion(windowId: number): boolean;
  /** The CLI's session starts still being placed (`CliConversationHooks`); `settle` is false when one stays unplaced. */
  cliStarts: { settle(serverName: string): Promise<boolean> };
  threads: Pick<ThreadConversations, 'add' | 'archiveOne' | 'takeBack'>;
  /** Rejects for a project that is being deleted: nothing is started or sent in it. */
  assertProjectOpen(projectId: number): void;
  /** Folders being removed: no conversation is begun or started in one. */
  folders: { isBeingRemoved(serverName: string, folder: string): boolean };
  /** A thread's row changed with one of its conversations. */
  threadChanged(threadId: number): void;
  composeReferences: SessionServiceDeps['composeReferences'];
  answerContinued: SessionServiceDeps['answerContinued'];
  notify(sessionId: number): void;
  tools: ConversationTools;
  claudeEnv(server: ServerConfig): Record<string, string>;
  /** A question or permission request started waiting for the user (a push notification goes out). */
  waiting(event: SessionWaiting): void;
  warn(message: string): void;
  /** See `SessionHandoffDeps.appControlBlocksMisao`. */
  appControlBlocksMisao(): Promise<boolean>;
}

export interface Sessions {
  /** This hub's ID, which its files on an agent's machine are kept under. */
  hubId: string;
  service: SessionService;
  forks: SessionForks;
  transcript: SessionTranscript;
  /** The attachment folders a conversation or a window's chat may read. */
  attachmentFolders: AttachmentFolders;
  /** What archiving a thread does to its conversations. */
  putAway: SessionPutAway;
  /** Between the chat and a terminal. */
  handoff: SessionHandoff;
  /** The conversation of a terminal window, taken into a chat. */
  adoption: AdoptWindow;
  events: SessionEvents;
  requests: SessionRequests;
  /** Picks up the conversations after a start of the hub, and keeps looking at the unfinished ones. */
  recover(): Promise<void>;
  /** Drops the connections (the runners stay) and waits for what is being picked up. */
  stop(): Promise<void>;
  /** The server was edited or reinstalled: its conversations are reached again as it is now. */
  serverChanged(previous: ServerConfig): void;
  /** Whether a runner holds the conversation now (the key of a conversation works only then). */
  holdsRunner(sessionId: number): boolean;
  /** Rejects with the reason when no conversation could be started on the server now. */
  assertServerReady(serverName: string): Promise<void>;
  /** What servers/ asks before it removes a server or declares it isolated. */
  servers: ServerConversations;
  /** Whether a CLI window of the conversation is being made at this moment. */
  isOpening(sessionId: number): boolean;
  /** Whether a runner or a `claude` of the conversation is a process. */
  isRunning(sessionId: number): Promise<boolean>;
  cliCertain: CliCertainty;
  /** What `azito rollback` asks of the conversations (the command builds its own from the same parts). */
  runningWork: ActiveWorkSource;
  stopRunners(): Promise<void>;
}

export function createSessions(deps: SessionsDeps): Sessions {
  const sessions = new SqliteSessionRepository(deps.db);
  const turns = new SqliteTurnRepository(deps.db);
  const local = new LocalRunnerHost(hostOptions(deps, sessions));
  const hubId = readHubId(deps.dataDir);
  const records = agentRecords(deps.dataDir, hubId);
  const agentHosts = { sessions, serverRepo: deps.serverRepo, transportFactory: deps.transportFactory, hubId, records, timing: deps.timing };
  let stopped = false;
  const gate = stopGate(() => stopped);
  // Kept for a conversation whose record is removed while its runner lives: it still counts, and is still reached.
  const machines = new Map<number, string>();
  const machineOf = (sessionId: number): string => {
    const name = sessions.find(sessionId)?.serverName;
    if (name !== undefined) machines.set(sessionId, name);
    return machines.get(sessionId) ?? '';
  };
  // `connect` sees to it itself: a connection made too late has to be closed.
  const listed = gate.call((server: ServerConfig) => storedOn(agentHosts, server));
  const host = gate.object(createRunnerHosts(deps, local, agentHosts, machines, machineOf, listed), ['connect']);
  const storedOnMachine = async (machine: string): Promise<number[]> => {
    const server = deps.serverRepo.findByName(machine);
    // Gated: the database is looked at with what comes back.
    const stored = await gate.call(() => (server?.type === 'agent' ? storedOn(agentHosts, server) : local.storedSessionIds()))();
    for (const id of stored) if (!sessions.find(id)) machines.set(id, machine);
    const recorded = server?.type === 'agent' ? remoteSessionIds(agentHosts).filter((id) => machineOf(id) === machine) : [];
    const gone = [...machines].filter(([id, name]) => name === machine && !sessions.find(id)).map(([id]) => id);
    return [...new Set([...stored, ...recorded, ...gone])];
  };
  const readiness = { ...agentHosts, transportFactory: deps.transportFactory, harnessPrefix: deps.harnessPrefix };
  const locations = gate.object(new StartLocationPolicy(deps));
  const searchLocations = gate.object(new RememberedLocations(new StartLocationPolicy(deps)));
  const requests = new SessionRequests(new SqliteRequestRepository(deps.db), (sessionId) => sessions.find(sessionId)!.harness);
  const events = new SessionEvents(deps.notify);
  const changed = (id: number): void => {
    const session = sessions.find(id);
    // A step's requests are told to the run that waits for them, not pushed.
    if (session && !session.forStep) {
      const { number, projectId, serverName, title } = session;
      // What is being read of the past may have closed again further on: said once it is all read.
      if (!runners.isReplaying(id)) {
        for (const { id: requestId, kind } of requests.takeUnannounced(id)) deps.waiting({ sessionId: id, requestId, number, projectId, serverName, title, kind });
      }
    }
    events.changed(id);
  };
  const claudeFolder = claudeFolders(deps.transportFactory, deps.configDir);
  const conversationExists = gate.call(conversationFiles({
    transportFactory: deps.transportFactory, transcriptSourceProvider: deps.transcriptSourceProvider,
    claudeFolder,
  }));
  const runners = new SessionRunners({
    host, sessions, turns, locations, resourceGuard: gate.object(deps.resourceGuard), storedOnMachine, requests, readerOf: harnessReader, tools: deps.tools, claudeEnv: deps.claudeEnv, maxChatsOf: deps.maxChatsOf, warn: deps.warn, blocked: deps.blocked, assertProjectOpen: deps.assertProjectOpen, folders: deps.folders,
    machineOf,
    underServerLock: gate.call((server, work) => deps.serverLock.withLock(server.name, async () => {
      if (stopped) throw new HubStoppingError();
      const now = deps.serverRepo.findByName(server.name);
      if (!now || now.type !== server.type) throw new SessionError(409, 'server_changed', `${server.name} was removed or changed: nothing was started`);
      if (now.isolationIntent) throw new SessionError(409, 'isolated_server', 'Chat is not available on an isolated server');
      // Before the runner is there: it may outlive the conversation's record.
      if (server.type === 'agent') records.note(server.name);
      return work();
    })),
    // This machine's hooks come with the hub; an agent server's are updated on their own.
    assertServerReady: gate.call((server, harness) => assertServerReady(readiness, server, harness)),
    remoteHub: gate.call((server: ServerConfig) => reachHubFrom(deps.transportFactory, server, deps.publicHubEndpoint)),
    conversationExists,
  });
  // Before anything is picked up: a message a copy of the data may have delivered already is not sent again by itself.
  onHubMoved(deps.dataDir, () => turns.breakUnfinished('hub_moved'));
  const readFork = gate.call(forkRecords(deps.transcriptSourceProvider));
  const forkPoints = new ForkPoints({ sessions, turns, serverRepo: deps.serverRepo, read: readFork, warn: deps.warn });
  const delivery = new SessionDelivery({ host, runners, sessions, turns, requests, mutex: deps.mutex, forkPoints, changed, warn: deps.warn });
  // Only an agent server's connection can be lost while its runner stays out of reach.
  const reconnections = new Reconnections({
    reconcile: (id) => pickUp(id),
    isConnected: (id) => runners.get(id) !== null,
    isRunning: (id) => host.isRunning(id),
    // A conversation the CLI has was given up by its runner first: what still runs of it is the CLI's own `claude`.
    mayHaveRunner: (id) => {
      const session = sessions.find(id);
      return session !== null && session.archivedAt === null && session.owner !== 'cli';
    },
    changed,
  });
  const reconnectLater = (id: number): void => {
    if (agentServerOf(agentHosts, id)) reconnections.add(id);
  };
  const service = new SessionService({
    sessions, turns, requests, runners, delivery, host, locations, searchLocations, tools: deps.tools, configDir: deps.configDir, threads: deps.threads, threadChanged: deps.threadChanged, composeReferences: deps.composeReferences, answerContinued: deps.answerContinued, changed, warn: deps.warn,
    isUnreachable: (id) => reconnections.isUnreachable(id),
  });
  // What is being picked up now: waited for before the hub closes its database.
  const underWay = new Set<Promise<void>>();
  const pickUp = (id: number): Promise<void> => {
    if (stopped) return Promise.resolve();
    const run = delivery.reconcile(id);
    const settled = run.catch(() => undefined);
    underWay.add(settled);
    void settled.then(() => underWay.delete(settled));
    return run;
  };
  const certainty = {
    sessions, windows: deps.windows, transcriptSourceProvider: deps.transcriptSourceProvider, claudeFolder, warn: deps.warn,
    settle: (serverName: string) => deps.cliStarts.settle(serverName),
  };
  const cliCertain = cliCertainty(certainty);
  const terminal = gate.object(deps.terminal(gate));
  const unseen = new UnseenHandback({ sessions, runners, terminal, tools: deps.tools, changed, warn: deps.warn });
  const handoff = new SessionHandoff({
    unseen, cliCertain: gate.call(cliCertain),
    sessions, turns, requests, runners, delivery, conversationExists, changed, warn: deps.warn, tools: deps.tools,
    claudeFolder: gate.call(claudeFolder), records: gate.object(handoffRecords(deps.transcriptSourceProvider, deps.warn)),
    terminal, server: (name) => deps.serverRepo.findByName(name) ?? null, appControlBlocksMisao: deps.appControlBlocksMisao,
  });
  const adoption = new AdoptWindow({
    sessions, terminal, handoff, locations, cliCertain: gate.call(unwrittenCertainty(certainty)), conversationExists, changed, warn: deps.warn,
    windows: deps.windows, threads: deps.threads, mutex: deps.mutex, transcriptSourceProvider: deps.transcriptSourceProvider,
    claudeFolder: gate.call(claudeFolder), localConfigDir: deps.configDir,
    server: (name) => deps.serverRepo.findByName(name) ?? null,
    assertNotBlocked: () => runners.assertNotBlocked(),
    assertServerReady: gate.call((server: ServerConfig, harness: ConversationHarness) => assertServerReady(readiness, server, harness)),
    hasPendingQuestion: deps.hasPendingQuestion,
  });
  const putAway = new SessionPutAway({
    sessions, turns, requests, runners, delivery, host, service, handoff, tools: deps.tools, serverRepo: deps.serverRepo, windows: deps.windows, changed,
  });
  const reconcile = (id: number): Promise<void> => pickUp(id).catch((err: unknown) => {
    deps.warn(`[sessions] conversation ${id} could not be picked up: ${err instanceof Error ? err.message : String(err)}`);
  });
  /** What a periodic look last failed with: the same failure again is not logged again. */
  const lookFailures = new Set<string>();
  /** A periodic look, waited for by a stop like anything else under way. */
  const look = (work: Promise<unknown>, id: number, failed: string): void => {
    const settled = work.then(() => undefined, (err: unknown) => {
      const line = `[sessions] conversation ${id}: ${failed}: ${err instanceof Error ? err.message : String(err)}`;
      if (stopped || lookFailures.has(line)) return;
      lookFailures.add(line);
      deps.warn(line);
    });
    underWay.add(settled);
    void settled.then(() => underWay.delete(settled));
  };
  const forks = new SessionForks({
    sessions, delivery, runners, locations, records: readFork, threads: deps.threads, transportFactory: deps.transportFactory, changed, warn: deps.warn,
  });
  runners.listen({
    changed: (id) => {
      changed(id);
      // The first turn of a fork is over: whether it went on from the right reply is checked now.
      if (forkPoints.isDue(id)) void reconcile(id);
    },
    partial: (id, data) => events.partial(id, data),
    lost: (id) => {
      reconnectLater(id);
      void reconcile(id);
    },
    resume: (id) => void reconcile(id),
    ifFree: (id, work) => delivery.ifFree(id, work),
    isFree: (id) => delivery.isFree(id),
  });
  const servers = new ServerConversations({
    sessions, turns, requests, unseen, ifFree: (id, work) => delivery.ifFree(id, work), hostOf: (server) => agentHostOf(agentHosts, server),
    storedOn: listed, released: (name) => records.forget(name), log: deps.warn,
  });
  let timer: ReturnType<typeof setInterval> | null = null;
  const attachmentFolders = new AttachmentFolders(sessions);
  return {
    hubId,
    service,
    forks,
    attachmentFolders,
    transcript: new SessionTranscript({
      sessions, turns, attachmentFolders, transcriptSourceProvider: deps.transcriptSourceProvider, server: (name) => deps.serverRepo.findByName(name) ?? null,
    }),
    putAway,
    handoff,
    adoption,
    cliCertain,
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
      for (const server of deps.serverRepo.findAll()) {
        if (stopped) return;
        await servers.sweep(server, deps.warn);
      }
      if (stopped) return;
      const open = sessions.list({ archived: false });
      for (const session of open) {
        if (session.runnerInstance === 0) continue;
        if (session.owner !== 'cli') runners.markUnreached(session.id);
        reconnectLater(session.id);
      }
      for (const session of open) {
        await reconcile(session.id);
        // The hub may be going down already (recovering waits on the hosts).
        if (stopped) return;
        if (session.owner !== 'cli') continue;
        await handoff.recover(session.id).catch((err: unknown) => {
          deps.warn(`[sessions] conversation ${session.id}: its CLI window could not be looked for: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
      // The hub may be going down already (recovering waits on the hosts).
      if (stopped || timer) return;
      timer = setInterval(() => {
        if (runners.isBlocked) return;
        void reconnections.retry();
        for (const session of sessions.list({ archived: false })) {
          if (session.owner === 'cli') {
            look(handoff.watchWindow(session.id), session.id, 'its CLI window could not be looked at');
            continue;
          }
          // A connected runner needs only the answers held back while the gate was closed.
          const runner = runners.get(session.id);
          if (runner) {
            deps.tools.runnerAlive(session.id, session.generation, runner.instance);
            runners.flushAnswers(session.id);
            if (runners.mustBeReplaced(session)) {
              look(delivery.ifFree(session.id, async () => {
                await runners.replaceOutOfBounds(session);
                return true;
              }), session.id, 'its claude could not be replaced yet');
            }
            if (turns.undelivered(session.id).length > 0) void reconcile(session.id);
            continue;
          }
          if (turns.unfinished(session.id).length > 0 || requests.hasWaiting(session.id) || runners.isLost(session.id)) void reconcile(session.id);
        }
      }, deps.reconcileIntervalMs);
      timer.unref();
    },
    stop: async () => {
      stopped = true;
      if (timer) clearInterval(timer);
      reconnections.stop();
      runners.close();
      // A host that does not answer is not waited for long: what comes back after the stop touches nothing.
      let waited: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all(underWay), new Promise<void>((resolve) => { waited = setTimeout(resolve, STOP_WAIT_MS); })]);
      clearTimeout(waited);
    },
    serverChanged: (previous) => runners.disconnect(previous.name),
    servers,
    assertServerReady: async (serverName) => {
      const server = deps.serverRepo.findByName(serverName);
      // An unknown name is the start's own refusal to give.
      if (server) await assertServerReady(readiness, server, NEW_CONVERSATION_HARNESS);
    },
    // On this machine the runner's lock says it; for an agent server, the hub's own connection to it.
    holdsRunner: (id) => (agentServerOf(agentHosts, id) ? runners.holdsRemote(id) : local.holdsRunner(id)),
    isOpening: (id) => handoff.isOpening(id),
    isRunning: (id) => host.isRunning(id),
    runningWork: conversationWork(deps.db, host),
    stopRunners: () => stopRunners(deps.db, host, deps.warn),
  };
}

const STOP_WAIT_MS = 10_000;

/** The host of each conversation: this machine's, or the agent server's it is on. */
function createRunnerHosts(
  deps: SessionsDeps, local: LocalRunnerHost, agents: AgentHostsDeps, machines: Map<number, string>, machineOf: (id: number) => string,
  listed: (server: ServerConfig) => Promise<number[]>,
): RunnerHosts {
  return new RunnerHosts({
    local,
    of: (sessionId) => {
      // A server that was removed (its runners were ended first, or end by themselves) is not asked: the conversation can
      // still be archived. Nothing starts for it: there is no folder to start in.
      const server = deps.serverRepo.findByName(machineOf(sessionId));
      return server?.type === 'agent' ? agentHostOf(agents, server) : local;
    },
    // What the hub has on record, and what the agent servers hold that it no longer has (counted toward their limit). One
    // that cannot be listed now starts nothing either.
    remoteSessionIds: async () => {
      for (const server of deps.serverRepo.findAll().filter((s) => s.type === 'agent')) {
        const stored = await listed(server).catch((err: unknown) => {
          if (err instanceof HubStoppingError) throw err;
          return []; // one that cannot be listed starts nothing either
        });
        for (const id of stored) if (!agents.sessions.identity(id)) machines.set(id, server.name);
      }
      const gone = [...machines].filter(([id]) => !agents.sessions.identity(id)).map(([id]) => id);
      return [...remoteSessionIds(agents), ...gone];
    },
  });
}

function hostOptions(deps: SessionsDeps, sessions: SqliteSessionRepository): LocalRunnerHostOptions {
  const { hostEnv } = deps;
  const local = deps.serverRepo.findAll().find((s) => s.type === 'local');
  return {
    root: path.join(deps.dataDir, 'sessions'),
    dbGeneration: CURRENT_GENERATION,
    conversationIds: (id) => idsToLookFor(sessions, id),
    harnessesOf: (id) => processesOf(sessions.find(id)?.harness),
    // Asked for a start only, which there is a row for.
    hostHarnessOf: (id) => conversationHarness(sessions.find(id)!.harness).host(deps.claudeCommand),
    inspect: processInspector(hostEnv.platform, process.getuid?.() ?? 0, (spec) => runCommandSpec(spec, runHostOf(hostEnv))),
    platform: hostEnv.platform,
    uid: process.getuid?.() ?? 0,
    env: deps.env,
    guard: deps.secretFileGuard,
    runnerCommand: deps.runnerCommand,
    listProcesses: async () => {
      if (!local) throw new Error('No local server is registered');
      return deps.transportFactory.getTransport(local).listProcesses();
    },
    timing: deps.timing,
    ...(deps.cgroup ? { cgroup: deps.cgroup } : {}),
    ...(hostEnv.platform === 'win32' ? { windows: windowsTaskEnv(hostEnv) } : {}),
  };
}
