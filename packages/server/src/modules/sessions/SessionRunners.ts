import type { HarnessReader } from '../../shared/sessionRunner/harness/HarnessEvents';
import { NO_WORK, RUNNER_FEATURE_PERMISSION_MODE, RUNNER_FEATURE_SCHEDULES_UNKNOWN, hasSchedules, type OutputRecord, type RunnerWork } from '../../shared/sessionRunner/protocol';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { HubStoppingError } from './stopGate';
import type { RunnerDirRef } from '../../shared/sessionRunner/sessionFiles';
import { ResourceExhaustedError, type ResourceGuard, type ResourceUnavailable } from '../servers/resources/ResourceGuard';
import type { ServerConfig } from '../servers/Server';
import type { BlockedReason } from '../system/generation/ConfirmationGate';
import { ExecutionBlockedError } from '../system/generation/ExecutionBlockedError';
import type { IRunnerHost } from './host/IRunnerHost';
import { randomUUID } from 'crypto';
import { RunnerUnreachableError, type RunnerLink, type RunnerLinkHandlers, type Welcome } from './host/RunnerLink';
import { applyRunnerRecord } from './applyRunnerRecord';
import type { ConversationTools, ToolsGrant } from './ConversationTools';
import type { ConversationHarness } from './harness/ConversationHarness';
import { conversationHarness, findConversationHarness } from './harness/conversationHarnesses';
import type { RemoteHub, ToolsUnavailableReason } from './remoteTools';
import { RunnerSlots, type ScheduledConversation } from './RunnerSlots';
import type { SessionRequests } from './requests/SessionRequests';
import { startModeOf, type StartMode } from './startMode';
import { SessionError, type Session, type SessionProblem } from './Session';
import { ISOLATION_MASKED_ENV } from '../../shared/auth/isolationMaskedEnv';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';
import { assertTrusted, type StartLocation, type StartLocationPolicy } from './StartLocationPolicy';

const CONNECT_TIMEOUT_MS = 30_000;
const CONNECT_POLL_MS = 100;
const RETIRE_TIMEOUT_MS = 15_000;
/** How long a runner that is ending gets before a conversation that does not answer is given up on. */
const ENDING_WAIT_MS = 3000;
/** How long `claude` gets to take another permission mode before it is taken not to. */
const PERMISSION_MODE_TIMEOUT_MS = 10_000;

export interface RunnerEvents {
  /** Turns of a conversation changed. */
  changed(sessionId: number): void;
  /** Text the agent is writing now; not stored. */
  partial(sessionId: number, data: Record<string, unknown>): void;
  /** The connection to a conversation's runner ended. */
  lost(sessionId: number): void;
  /** What held a message back from being delivered (the runner had to be started again, and it was working) has ended. */
  resume(sessionId: number): void;
  /** Runs `work` if nothing else is at this conversation's runner; false otherwise. */
  ifFree(sessionId: number, work: () => Promise<boolean>): Promise<boolean>;
  /** Whether nothing else is at this conversation's runner now (what `ifFree` would run on). */
  isFree(sessionId: number): boolean;
}

export interface SessionRunnersDeps {
  host: IRunnerHost;
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  locations: StartLocationPolicy;
  resourceGuard: ResourceGuard;
  /** Rejects with the reason when a server is not ready to run a conversation. */
  assertServerReady(server: ServerConfig, harness: ConversationHarness): Promise<void>;
  /** Where the hub's tools are reached from an agent server, or why they cannot be. */
  remoteHub(server: ServerConfig): Promise<RemoteHub>;
  /**
   * Runs `work` while the server cannot be removed or changed (the lock those take). Rejects without running it when the
   * server is no longer the one `server` was read as.
   */
  underServerLock<T>(server: ServerConfig, work: () => Promise<T>): Promise<T>;
  /** The server a conversation is (or, once its record is gone, was) on: each has places of its own. */
  machineOf(sessionId: number): string;
  /** The conversations of one machine that may have a process there. */
  storedOnMachine(machine: string): Promise<number[]>;
  /** Whether the harness already has a file for this conversation on the server. Rejects when that cannot be told. */
  conversationExists(server: ServerConfig, session: Session): Promise<boolean>;
  requests: SessionRequests;
  readerOf(harness: string): HarnessReader;
  tools: ConversationTools;
  /** What the hub adds to the environment of a conversation's `claude` on this server, read as of now. */
  claudeEnv(server: ServerConfig): Record<string, string>;
  blocked(): BlockedReason | null;
  /** Rejects for a project that is being deleted. */
  assertProjectOpen(projectId: number): void;
  folders: { assertStays(serverName: string, folder: string): void };
  /** How many chats may run at once on a server; null = unlimited. */
  maxChatsOf(serverName: string): number | null;
  warn(message: string): void;
}

export interface LiveRunner {
  link: RunnerLink;
  launchSignature: string;
  closed: Promise<void>;
  instance: number;
  /** What the runner said it can be asked to do (`welcome.features`). */
  features: string[];
  work: RunnerWork;
  /** The permission mode the runner was asked to change to and did not: not asked again. */
  refusedMode: Session['permissionMode'] | null;
  /** How many changes of the permission mode the runner has not answered yet. */
  unansweredModes: number;
  /** The last record there was when this connection was made: up to it, what is read is the past. */
  replayUntil: number;
  lastUsedAt: number;
  /** What `claude` left on stderr when it ended; null while it has not. */
  claudeExit: string | null;
  /** The hub has asked it to end: what it had scheduled is dealt with by whoever asked. */
  endAsked: boolean;
}

/** The runner has to be started again for this message, and what it is doing is not to be cut off. */
export class RunnerBusyError extends SessionError {
  constructor() {
    super(409, 'settings_pending', 'The settings changed: send after the agent has finished (stop background work that does not end)');
  }
}

const processesLeft = (harness: string, reason: string): SessionError => new SessionError(
  409, 'harness_processes_left', `The runner of this conversation was not started as "${harness}" and could not be ended: ${reason}`, { reason },
);

const launchOf = (session: Session, instance: number): string => `${session.generation}/${instance}`;

/** The running `claude` asks less than the conversation is now set to. Only a change to no prompts is known to loosen. */
const isLooser = (runner: LiveRunner, session: Session): boolean => (
  session.permissionMode !== 'bypassPermissions'
    && conversationHarness(session.harness).settings.applied(runner.launchSignature).permissionMode !== session.permissionMode
);

/** What the running `claude` may do is more than the conversation allows now: it is not left to go on like that. */
const isOutOfBounds = (runner: LiveRunner, session: Session): boolean => (
  isLooser(runner, session) || conversationHarness(session.harness).settings.holdsMoreThanAllowed(session, runner.launchSignature)
);

const PROBLEM_MESSAGES: Record<SessionProblem, string> = {
  conversation_conflict: 'This conversation was given an ID that another one already has: it was stopped. Start a new conversation',
  fork_point_missing: 'This conversation was not forked from the reply asked for: it was stopped. Start a new conversation',
  fork_incomplete: 'Taking over the conversation was cut off: this one was stopped. Fork from the same reply again',
};

/** A conversation the hub stopped following is not sent to or resumed. */
export function assertNoProblem(session: Session): void {
  if (session.problem === null) return;
  throw new SessionError(409, session.problem, PROBLEM_MESSAGES[session.problem]);
}

/** While a terminal has the conversation, nothing of the chat writes to it. */
export function assertChatHasIt(session: Session): void {
  if (session.owner !== 'chat') throw new SessionError(409, 'owned_by_terminal', 'This conversation is open in a CLI window: go back to the chat first');
}

const NO_EVENTS: RunnerEvents = { changed: () => {}, partial: () => {}, lost: () => {}, resume: () => {}, ifFree: async () => false, isFree: () => false };

const ref = (session: Session): RunnerDirRef => ({ sessionId: session.id, sessionGeneration: session.generation });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What a runner said it can do comes from another process: only a list of strings counts, anything else is none. */
function featuresOf(value: unknown): string[] {
  return Array.isArray(value) && value.every((item): item is string => typeof item === 'string') ? value : [];
}

/**
 * A runner from before `schedules_unknown` cannot be taken at its word: it may say nothing of schedules, or not of the ones
 * it was not told of. There may be some, whatever it lists.
 */
function workOf(work: RunnerWork, features: readonly string[]): RunnerWork {
  const schedulesUnknown = !features.includes(RUNNER_FEATURE_SCHEDULES_UNKNOWN) || work.schedulesUnknown;
  return { ...work, schedules: work.schedules ?? [], schedulesUnknown };
}

/**
 * The hub's connections to the session runners. A runner is started in one place only (`start`), so that every condition
 * on starting an agent is checked there. The caller serializes the calls for one conversation.
 */
export class SessionRunners {
  private readonly live = new Map<number, LiveRunner>();
  private events: RunnerEvents = NO_EVENTS;

  readonly slots: RunnerSlots;
  /** Runners whose connection ended and whose process is not yet known to be gone; true: one that was at work of its own. */
  private readonly lostRunners = new Map<number, boolean>();
  /** Conversations with a message held back until their runner is done. */
  private readonly deferred = new Set<number>();
  /** Being started now: `claude` may call the hub before the hub is connected to its runner. */
  private readonly starting = new Set<number>();
  private closing = false;
  /** Starts (`<session>/<instance>`) whose runner was refused and did not end: not connected to again. */
  private readonly refused = new Set<string>();
  /** Ended for a new start while something was scheduled: if that start fails, nothing runs it. */
  private readonly replacedScheduled = new Set<number>();
  /** Counted for each change of a server: a connection asked for before it is not used after it. */
  private readonly serverChanges = new Map<string, number>();

  constructor(private readonly deps: SessionRunnersDeps) {
    this.slots = new RunnerSlots((machine) => deps.maxChatsOf(machine), {
      // The server's name stands for its machine (a local server's rows are one since the merge of servers).
      machineOf: (id) => deps.machineOf(id),
      isRunning: (id) => this.holdsSlot(id),
      isConnected: (id) => this.live.has(id),
      existing: (id) => this.existing(deps.machineOf(id)),
      endIdle: (id) => this.endIdle(id),
      idleCandidates: (id) => this.idleCandidates(id),
      scheduled: (id) => this.scheduled(id),
    });
  }

  /**
   * Whether the hub is connected to the runner of an agent server's conversation, or is starting it now. What a key of such a
   * conversation is good by: the runner's lock is on the other machine.
   */
  holdsRemote(sessionId: number): boolean {
    const runner = this.live.get(sessionId);
    return this.starting.has(sessionId) || (runner !== undefined && runner.instance === this.deps.sessions.find(sessionId)?.runnerInstance);
  }

  /** Asked with nothing awaited before what is written down or started in the folder. */
  assertFolderStays(serverName: string, folder: string): void {
    this.deps.folders.assertStays(serverName, folder);
  }

  /** A conversation takes no lock of a thread: its project's deletion refuses it here. */
  assertProjectOpen(projectId: number): void {
    this.deps.assertProjectOpen(projectId);
  }

  /** Throws while an upgrade is not confirmed (or a rollback is under way): nothing is started or sent then. */
  assertNotBlocked(): void {
    const reason = this.deps.blocked();
    if (reason) throw new ExecutionBlockedError(reason);
  }

  get isBlocked(): boolean {
    return this.deps.blocked() !== null;
  }

  work(sessionId: number): RunnerWork {
    return this.live.get(sessionId)?.work ?? NO_WORK;
  }

  /** What is scheduled in a conversation: what its runner says, and what a CLI may have made that no runner has heard of. */
  schedulesOf(session: Session): Pick<RunnerWork, 'schedules' | 'schedulesUnknown'> {
    const { schedules, schedulesUnknown } = this.work(session.id);
    return { schedules, schedulesUnknown: schedulesUnknown || session.schedulesUnknown };
  }

  /** Waits for a process that is ending; false when it is still there after `ms`. */
  async waitUntilGone(sessionId: number, ms: number = ENDING_WAIT_MS): Promise<boolean> {
    const deadline = Date.now() + ms;
    while (await this.deps.host.isRunning(sessionId)) {
      if (Date.now() > deadline) return false;
      await sleep(CONNECT_POLL_MS);
    }
    return true;
  }

  /** Whether a conversation counts toward the limit. One opened in the CLI is not a chat that runs, though its `claude` is there. */
  private async holdsSlot(sessionId: number): Promise<boolean> {
    return this.deps.sessions.find(sessionId)?.owner !== 'cli' && this.deps.host.isRunning(sessionId);
  }

  /** The conversations with a process from before this hub started: they count toward the limit whether or not they answer. */
  private async existing(machine: string): Promise<number[]> {
    const found: number[] = [];
    // A machine that cannot be asked keeps its places: they are not known to be free, and the others' starts go on.
    for (const id of await this.deps.storedOnMachine(machine)) if (await this.holdsSlot(id).catch(() => true)) found.push(id);
    return found;
  }

  /**
   * Ends the idle runner used longest ago. Only one that nothing is working on or waiting for, and whose conversation no one
   * is busy with right now; the runner itself refuses if it began something in the meantime.
   */
  private async endIdle(wanted: number): Promise<boolean> {
    const oldestFirst = [...this.live].sort(([, a], [, b]) => a.lastUsedAt - b.lastUsedAt).map(([id]) => id);
    const machine = this.deps.machineOf(wanted);
    for (const id of oldestFirst) {
      if (id === wanted || this.deps.machineOf(id) !== machine || !this.isIdle(id)) continue;
      const ended = await this.events.ifFree(id, async () => this.isIdle(id) && this.endRunner(id, true, true));
      if (ended) return true;
    }
    return false;
  }

  private isIdle(sessionId: number): boolean {
    const runner = this.live.get(sessionId);
    if (!runner || runner.work.selfTurn !== null || runner.work.background.length > 0 || hasSchedules(runner.work)) return false;
    if (this.deps.requests.hasWaiting(sessionId)) return false;
    return this.deps.turns.unfinished(sessionId).length === 0 && this.deps.turns.undelivered(sessionId).length === 0;
  }

  /** How many of the live runners on `wanted`'s machine `endIdle` could end now (not its own). */
  private idleCandidates(wanted: number): number {
    const machine = this.deps.machineOf(wanted);
    let count = 0;
    for (const id of this.live.keys()) {
      if (id !== wanted && this.deps.machineOf(id) === machine && this.events.isFree(id) && this.isIdle(id)) count++;
    }
    return count;
  }

  isLost(sessionId: number): boolean {
    return this.lostRunners.has(sessionId);
  }

  /**
   * A conversation that had a runner before the hub started: it may be at work until the hub is connected to it or its
   * process is seen to be gone, so it counts as lost until then.
   */
  markUnreached(sessionId: number): void {
    if (!this.live.has(sessionId) && !this.lostRunners.has(sessionId)) this.lostRunners.set(sessionId, false);
  }

  /** Whether a lost runner was at a turn of its own or had background work, which no message of the hub speaks for. */
  hasLostWork(sessionId: number): boolean {
    return this.lostRunners.get(sessionId) === true;
  }

  /** The process of a lost runner is gone: what it was doing is cut off. False: none was lost. */
  settleLost(sessionId: number): boolean {
    if (!this.lostRunners.has(sessionId)) return false;
    // One that ended by itself may have said so in what it wrote.
    if (this.hasLostWork(sessionId) && this.deps.sessions.find(sessionId)?.lastResult?.end !== 'broken') {
      this.deps.sessions.setLastResult(sessionId, { end: 'broken', reason: 'runner_lost', reply: '' });
    }
    this.lostRunners.delete(sessionId);
    return true;
  }

  /** For a caller that saw the process gone and is putting the conversation away: nothing is said of what it was doing. */
  forgetLost(sessionId: number): void {
    this.lostRunners.delete(sessionId);
  }

  /** Closes the connection to a runner that does not answer: what waits on it is told so. */
  drop(sessionId: number): void {
    this.live.get(sessionId)?.link.close();
  }

  /** The conversations on `wanted`'s machine that keep their place because something is scheduled. */
  private scheduled(wanted: number): ScheduledConversation[] {
    const machine = this.deps.machineOf(wanted);
    return [...this.live].flatMap(([id, runner]) => {
      if (id === wanted || this.deps.machineOf(id) !== machine || !hasSchedules(runner.work)) return [];
      const session = this.deps.sessions.find(id);
      return session ? [{ id, number: session.number, title: session.title }] : [];
    });
  }

  listen(events: RunnerEvents): void {
    this.events = events;
  }

  get(sessionId: number): LiveRunner | null {
    return this.live.get(sessionId) ?? null;
  }

  /** The connection to the runner that is already there, or null when none answers. */
  async attach(session: Session): Promise<LiveRunner | null> {
    const existing = this.live.get(session.id);
    if (existing) return existing;
    // Nothing is exchanged with the runner of a harness this version does not have: what it says would be misread.
    if (session.runnerInstance === 0 || !findConversationHarness(session.harness)) return null;
    try {
      return await this.connect(session, session.runnerInstance);
    } catch (err) {
      if (err instanceof RunnerUnreachableError) return null;
      throw err;
    }
  }

  /**
   * The runner to send to: the connected one, or a new start. A runner started with other settings is ended first. While
   * a runner or a claude of this conversation is still a process, no second one is started.
   */
  async ensure(session: Session): Promise<LiveRunner> {
    assertNoProblem(this.deps.sessions.find(session.id)!);
    conversationHarness(session.harness);
    const current = await this.attach(session);
    if (current) await this.syncPermissionMode(session);
    if (current && this.isCurrent(current, session)) return current;
    if (current) await this.replace(session);
    else await this.assertNoOtherProcess(session.id);
    return this.start(session);
  }

  /** Whether the runner's `claude` is what a start would make now: the same settings, and no rule of an earlier conversation. */
  isCurrent(runner: LiveRunner, session: Session): boolean {
    if (this.deps.requests.holdsEarlierRules(session.id, launchOf(session, runner.instance))) return false;
    if (runner.launchSignature === conversationHarness(session.harness).settings.signature(session)) return true;
    // A stricter permission, or a key or tool that is to be taken away, never waits for a schedule.
    if (isOutOfBounds(runner, session)) return false;
    // Other changes wait for what a new start would not have: the message goes with the current ones until then.
    return runner.work.schedules.some((schedule) => !schedule.survivesRestart);
  }

  /** Has the running `claude` follow the conversation's permission mode, where it can; in a turn too. */
  async syncPermissionMode(session: Session): Promise<void> {
    const runner = this.live.get(session.id);
    const mode = session.permissionMode;
    if (!runner || !runner.features.includes(RUNNER_FEATURE_PERMISSION_MODE) || runner.refusedMode === mode) return;
    const { settings } = conversationHarness(session.harness);
    // With a change on its way, what is applied is not what will be: the mode is sent after it, whatever it is now.
    if (settings.applied(runner.launchSignature).permissionMode === mode && runner.unansweredModes === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    runner.unansweredModes += 1;
    // A connection that ends first tells nothing: the next one says what the runner is set to.
    const answer = runner.link.setPermissionMode(randomUUID(), mode, settings.withPermissionMode(runner.launchSignature, mode))
      .then((receipt) => {
        runner.unansweredModes -= 1;
        return receipt;
      }, (err: unknown) => {
        if (err instanceof RunnerUnreachableError) return null;
        throw err;
      });
    const receipt = await Promise.race([
      answer,
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PERMISSION_MODE_TIMEOUT_MS); }),
    ]);
    clearTimeout(timer);
    runner.refusedMode = receipt?.outcome === 'delivered' ? null : mode;
  }

  /** Whether the running `claude` still asks less than it should, or has a key it is not to have. */
  mustBeReplaced(session: Session): boolean {
    const runner = this.live.get(session.id);
    return runner !== undefined && isOutOfBounds(runner, session);
  }

  /**
   * For a stricter permission the running `claude` did not take, or a key it has and is not to: as soon as it is doing
   * nothing it is ended, and started again when it had schedules (they run only while it does).
   */
  async replaceOutOfBounds(session: Session): Promise<void> {
    await this.syncPermissionMode(session);
    const runner = this.live.get(session.id);
    if (!runner || !isOutOfBounds(runner, session) || this.isWorking(session.id) || this.deps.turns.unfinished(session.id).length > 0) return;
    if (!hasSchedules(runner.work)) {
      await this.endRunner(session.id, true);
      return;
    }
    await this.replace(session);
    await this.start(session);
  }

  /** Ends a runner for a new start of its conversation: only once a start is seen to be possible, keeping its place. */
  async replace(session: Session): Promise<ResourceUnavailable | null> {
    const { skipped } = await this.assertMayRun(session);
    const runner = this.live.get(session.id);
    const scheduled = runner !== undefined && hasSchedules(runner.work);
    this.slots.keep(session.id);
    await this.endForRestart(session.id);
    if (scheduled) this.replacedScheduled.add(session.id);
    return skipped;
  }

  /** Whether what is read of this conversation now is what happened before the hub connected. */
  isReplaying(sessionId: number): boolean {
    const runner = this.live.get(sessionId);
    const session = this.deps.sessions.find(sessionId);
    return runner !== undefined && session !== null && this.deps.turns.cursor(sessionId, session.generation) < runner.replayUntil;
  }

  /**
   * Ends a runner that has to be replaced, only while it is doing nothing: it refuses by itself (`ifIdle`) when it began
   * something the hub has not read yet. Otherwise rejects, and `resume` is told when the work has ended.
   */
  async endForRestart(sessionId: number): Promise<void> {
    if (!this.isWorking(sessionId) && await this.endRunner(sessionId, true)) return;
    this.deferred.add(sessionId);
    throw new RunnerBusyError();
  }

  /** Whether `claude` has something it is not done with (a message not yet given to it does not count). */
  private isWorking(sessionId: number): boolean {
    const runner = this.live.get(sessionId);
    if (!runner) return false;
    if (runner.work.selfTurn !== null || runner.work.background.length > 0 || this.deps.requests.hasWaiting(sessionId)) return true;
    return this.deps.turns.unfinished(sessionId).some((turn) => this.deps.turns.command(turn.commandId)!.state === 'received');
  }

  private resumeDeferred(sessionId: number): void {
    if (!this.deferred.has(sessionId) || this.isWorking(sessionId)) return;
    this.deferred.delete(sessionId);
    this.events.resume(sessionId);
  }

  async assertNoOtherProcess(sessionId: number): Promise<void> {
    if (await this.waitUntilGone(sessionId)) return;
    const running = await this.deps.host.whatRuns(sessionId);
    const code = running?.confirmable ? 'unconfirmed_processes' : 'runner_unreachable';
    const details = running?.confirmable ? { launches: running.launches } : {};
    throw new SessionError(409, code, `This conversation was not started a second time: ${running?.reason ?? 'its process did not answer'}`, details);
  }

  /** The machine and folder of a conversation, as far as they are accepted now. */
  async locate(session: Session, locations: Pick<StartLocationPolicy, 'resolve'> = this.deps.locations): Promise<StartLocation> {
    const location = await locations.resolve(session.projectId, session.serverName, session.cwd).catch(async (err: unknown) => {
      // A conversation's folder that is gone (a run's worktree that was cleared away) is said as that.
      if (err instanceof SessionError && err.code === 'outside_project' && await this.isFolderGone(session)) {
        throw new SessionError(409, 'folder_removed', 'The working folder of this conversation has been removed: start a new conversation');
      }
      throw err;
    });
    assertTrusted(this.deps.sessions, session.projectId, location.server.name, location.root);
    if (location.cwd !== session.cwd) throw new SessionError(409, 'folder_moved', 'The folder of this conversation now resolves to another place');
    return location;
  }

  private async isFolderGone({ projectId, serverName, cwd }: Session): Promise<boolean> {
    return await this.deps.locations.registered(projectId, serverName).transport.files().stat(cwd) === null;
  }

  /** What is checked before a runner is started. Asked before a message is accepted, so that a refusal is an answer. */
  async assertMayStart(session: Session): Promise<{ server: ServerConfig; skipped: ResourceUnavailable | null }> {
    return this.sayingSchedulesStopped(session.id, async () => {
      assertChatHasIt(this.deps.sessions.find(session.id)!);
      const allowed = await this.assertMayRun(session);
      await this.slots.reserve(session.id);
      return allowed;
    });
  }

  /** A start that fails after its runner was ended for it is written on the conversation. */
  private async sayingSchedulesStopped<T>(sessionId: number, start: () => Promise<T>): Promise<T> {
    try {
      return await start();
    } catch (err) {
      // Neither says that it was not started.
      if (err instanceof HubStoppingError || err instanceof AgentUnreachableError) throw err;
      const turn = this.replacedScheduled.delete(sessionId) ? this.deps.turns.latest(sessionId) : null;
      if (turn) {
        this.deps.turns.addNotice(turn.id, { kind: 'schedules_stopped' });
        this.events.changed(sessionId);
      }
      throw err;
    }
  }

  /** What any start of an agent for this conversation needs, by the chat or in a CLI window. */
  async assertMayRun(session: Session): Promise<{ server: ServerConfig; skipped: ResourceUnavailable | null }> {
    this.assertNotBlocked();
    this.assertProjectOpen(session.projectId);
    const harness = conversationHarness(session.harness);
    const location = await this.locate(session);
    this.assertFolderStays(location.server.name, location.cwd);
    await this.deps.assertServerReady(location.server, harness);
    const status = await this.deps.resourceGuard.check(location.server);
    if (!status.ok) throw new ResourceExhaustedError(location.server.name, status);
    return { server: location.server, skipped: status.skipped };
  }

  /** Ends a runner and waits until it and its claude are gone (not only until the connection is). */
  async retire(sessionId: number): Promise<void> {
    if (this.live.has(sessionId) && !(await this.endRunner(sessionId, false))) {
      throw new SessionError(409, 'runner_still_running', 'The process of this conversation did not end');
    }
  }

  private async endRunner(sessionId: number, ifIdle: boolean, keepSchedules = false): Promise<boolean> {
    const runner = this.live.get(sessionId);
    if (!runner) return false;
    // A runner that was not told of the doubt writes nothing of it down: without this the next one would say there is nothing.
    if (!runner.features.includes(RUNNER_FEATURE_SCHEDULES_UNKNOWN)) this.deps.sessions.setSchedulesUnknown(sessionId, true);
    runner.endAsked = true;
    runner.link.shutdown(ifIdle, keepSchedules);
    await this.closedInTime(runner.closed);
    // A runner that stayed connected did not take it (or is stuck): it still holds the conversation.
    if (this.live.get(sessionId) === runner) runner.endAsked = false;
    return this.live.get(sessionId) !== runner && this.waitUntilGone(sessionId, RETIRE_TIMEOUT_MS);
  }

  /** Sends what claude does not have yet to the runner that is connected. */
  flushAnswers(sessionId: number): void {
    const runner = this.live.get(sessionId);
    const session = this.deps.sessions.find(sessionId);
    if (runner && session) this.sendAnswers(session, runner.instance, runner.link);
  }

  get isClosing(): boolean {
    return this.closing;
  }

  /**
   * The server was edited: its connections were made with what it was before, so they are dropped (the runners stay) and
   * made again with what it is now.
   */
  disconnect(serverName: string): void {
    this.serverChanges.set(serverName, (this.serverChanges.get(serverName) ?? 0) + 1);
    for (const [sessionId, runner] of [...this.live]) {
      if (this.deps.machineOf(sessionId) !== serverName) continue;
      this.live.delete(sessionId);
      runner.link.close();
      this.events.lost(sessionId);
    }
  }

  /** Drops the connections without ending the runners (the hub is going away). */
  close(): void {
    this.closing = true;
    this.events = NO_EVENTS;
    for (const { link } of this.live.values()) link.close();
    this.live.clear();
  }

  /** Reads what runners left in the file while nobody was connected. */
  async drainFile(session: Session): Promise<boolean> {
    if (this.closing) return false;
    let changed = false;
    // A record already taken in meanwhile is passed over when it is applied (the cursor is looked at again there).
    const records = await this.deps.host.readOutput(ref(session), this.deps.turns.cursor(session.id, session.generation));
    for (const record of records) {
      if (this.closing || this.deps.sessions.find(session.id)!.problem !== null) break;
      changed = this.apply(session, record).changed || changed;
    }
    return changed;
  }

  /**
   * What `claude` of the latest runner said when it ended, from what that runner wrote; '' when it wrote no end. Read after
   * the runner is gone: its end may have been read before the receipt of the message it was given.
   */
  async lastExit(session: Session): Promise<string> {
    const records = await this.deps.host.readOutput(ref(session), 0);
    const exit = records.filter((r) => r.source === 'runner' && r.data.type === 'claude_exit' && r.data.instance === session.runnerInstance).at(-1);
    return typeof exit?.data.stderrTail === 'string' ? exit.data.stderrTail.trim().slice(-500) : '';
  }

  private start(session: Session): Promise<LiveRunner> {
    return this.sayingSchedulesStopped(session.id, async () => {
      const runner = await this.launchAndConnect(session);
      this.replacedScheduled.delete(session.id);
      return runner;
    });
  }

  private async launchAndConnect(session: Session): Promise<LiveRunner> {
    const { server } = await this.assertMayStart(session);
    await this.drainFile(session);
    // What was just read may have moved the conversation to another ID.
    const current = this.deps.sessions.find(session.id)!;
    const mode = startModeOf(current, await this.deps.conversationExists(server, current));
    if (mode.kind === 'resume') this.deps.sessions.markSeen(current.id, current);
    if (mode.kind === 'fork') await this.assertForkSource(server, current, mode.from);
    const hub = server.type === 'agent' ? await this.deps.remoteHub(server) : null;
    try {
      const instance = await this.deps.underServerLock(server, () => this.launch(server, current, mode, hub));
      return await this.connectStarted(current, instance);
    } finally {
      this.starting.delete(session.id);
    }
  }

  private async assertForkSource(server: ServerConfig, session: Session, from: string): Promise<void> {
    const source = { ...session, harnessSessionId: from, configDir: session.forkSource!.configDir };
    if (await this.deps.conversationExists(server, source)) return;
    throw new SessionError(409, 'fork_source_missing', 'The file of the conversation this one was forked from was not found: it was not started');
  }

  private async launch(server: ServerConfig, current: Session, mode: StartMode, hub: RemoteHub | null): Promise<number> {
    const harness = conversationHarness(current.harness);
    const instance = this.deps.sessions.nextRunnerInstance(current.id);
    // Every earlier start has been seen to end before this one.
    this.deps.requests.forgetLaunches(current.id);
    // Asked again after everything that took time: the gate may have closed meanwhile.
    this.assertNotBlocked();
    // The hub's tools are never why a conversation does not start.
    let missing: ToolsUnavailableReason | null = null;
    const without = (reason: string, kind: ToolsUnavailableReason = 'failed'): void => {
      missing = kind;
      this.deps.tools.runnerEnded(current.id, instance);
      this.deps.warn(`[sessions] conversation ${current.id}: started without the hub's tools: ${reason}`);
    };
    let grant: ToolsGrant | null = null;
    this.starting.add(current.id);
    if (hub && 'without' in hub) {
      without(hub.without, hub.without);
    } else {
      try {
        grant = this.deps.tools.grant(current, instance, hub?.at);
      } catch (err) {
        without(err instanceof Error ? err.message : String(err));
      }
    }
    try {
      await this.deps.host.launch({
        ref: ref(current),
        instance,
        cwd: current.cwd,
        args: harness.launchArgs(current, mode, grant?.allowedTools ?? []),
        configDir: current.configDir,
        // A step must not have the key with which what it waits for is answered.
        env: { ...this.deps.claudeEnv(server), ...(current.forStep && ISOLATION_MASKED_ENV) },
        launchSignature: harness.settings.signature(current),
        outputFrom: this.deps.turns.cursor(current.id, current.generation),
        schedulesUnknown: current.schedulesUnknown,
        mcp: grant && { config: grant.mcpConfig, env: grant.env, directHost: grant.directHost },
        toolsUnavailable: without,
      });
    } catch (err) {
      if (err instanceof HubStoppingError) throw err; // nothing is written: the next start looks at what is there
      // Not a failed start: whether it started is looked at again, and one that did has the key.
      if (err instanceof AgentUnreachableError) throw err;
      this.deps.tools.runnerEnded(current.id, instance);
      if (err instanceof SessionError) throw err; // it says why in words for the user
      this.deps.warn(`[sessions] conversation ${current.id}: the runner could not be started: ${err instanceof Error ? err.message : String(err)}`);
      throw new SessionError(502, 'start_failed', `${harness.label} could not be started on this machine (see the hub log)`);
    }
    this.noteToolsMissing(current.id, missing);
    return instance;
  }

  /** Said with the message the start is for. */
  private noteToolsMissing(sessionId: number, reason: ToolsUnavailableReason | null): void {
    const turn = reason === null ? undefined : this.deps.turns.unfinished(sessionId)[0];
    if (!turn) return;
    this.deps.turns.addNotice(turn.id, { kind: 'tools_unavailable', reason: reason! });
    this.events.changed(sessionId);
  }

  private async connectStarted(session: Session, instance: number): Promise<LiveRunner> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    for (;;) {
      try {
        return await this.connect(session, instance);
      } catch (err) {
        if (!(err instanceof RunnerUnreachableError)) throw err;
        // It wrote who it is and is gone: `claude` could not be started, or ended at once.
        const ended = await this.deps.host.hasStarted(ref(session), instance) && !(await this.deps.host.isRunning(session.id));
        if (ended || Date.now() > deadline) return this.failedStart(session);
        await sleep(CONNECT_POLL_MS);
      }
    }
  }

  private async failedStart(session: Session): Promise<never> {
    const records = await this.deps.host.readOutput(ref(session), this.deps.turns.cursor(session.id, session.generation));
    const exit = records.find((r) => r.source === 'runner' && r.data.type === 'claude_exit');
    await this.drainFile(session);
    const detail = String(exit?.data.stderrTail ?? '') || await this.deps.host.errorText(ref(session));
    throw new SessionError(502, 'start_failed', `${conversationHarness(session.harness).label} did not start: ${detail || 'the runner did not answer'}`);
  }

  private async connect(session: Session, instance: number): Promise<LiveRunner> {
    const start = `${session.id}/${instance}`;
    if (this.refused.has(start)) {
      const running = await this.deps.host.whatRuns(session.id);
      if (running) throw processesLeft(session.harness, running.reason);
      this.refused.delete(start);
      throw new RunnerUnreachableError('The refused session runner has ended');
    }
    let onClosed = (): void => {};
    const closed = new Promise<void>((resolve) => { onClosed = resolve; });
    let ended = false;
    let runner: LiveRunner | null = null;
    const early: OutputRecord[] = [];
    let earlyWork: RunnerWork | null = null;
    let earlySignature: string | null = null;
    const handlers: RunnerLinkHandlers = {
      onRecord: (record) => {
        if (this.closing) return;
        if (runner) this.receive(session, runner, record);
        else early.push(record);
      },
      onPartial: (data) => this.events.partial(session.id, data),
      onWork: (work) => {
        if (!runner) {
          earlyWork = work;
          return;
        }
        runner.work = workOf(work, runner.features);
        runner.lastUsedAt = Date.now();
        this.events.changed(session.id);
        this.resumeDeferred(session.id);
      },
      onSettings: (signature) => {
        if (!runner) {
          earlySignature = signature;
          return;
        }
        runner.launchSignature = signature;
        this.events.changed(session.id);
      },
      onClose: () => {
        ended = true;
        onClosed();
        if (runner === null || this.live.get(session.id) !== runner) return;
        this.keepDoubt(session.id, runner);
        this.live.delete(session.id);
        this.lostRunners.set(session.id, runner.work.selfTurn !== null || runner.work.background.length > 0);
        this.events.lost(session.id);
      },
    };
    const afterSeq = this.deps.turns.cursor(session.id, session.generation);
    const changes = this.serverChanges.get(session.serverName);
    const { link, welcome } = await this.deps.host.connect(ref(session), instance, afterSeq, handlers);
    if (this.closing || this.serverChanges.get(session.serverName) !== changes) {
      link.close();
      throw new RunnerUnreachableError(this.closing ? 'The hub is stopping' : 'The server was changed while connecting');
    }
    // It may end together with the runner's answer, before it is anyone's: there is no one to be told then.
    if (ended) throw new RunnerUnreachableError('The connection to the session runner ended as it was made');
    // An agent put back to an earlier version may have started another program, also where the answer of that start was lost.
    const harness = conversationHarness(session.harness);
    if (!harness.everyAgentRunsIt && welcome.harness !== harness.name) return this.refuseRunner(session, instance, link, closed, welcome.harness);
    const lastUsedAt = Date.parse(`${session.updatedAt.replace(' ', 'T')}Z`);
    const features = featuresOf(welcome.features);
    runner = {
      link, closed, instance, lastUsedAt, features, work: workOf(earlyWork ?? welcome.work, features), launchSignature: earlySignature ?? welcome.launchSignature,
      refusedMode: null, unansweredModes: 0, replayUntil: welcome.lastSeq, claudeExit: null, endAsked: false,
    };
    this.live.set(session.id, runner);
    // Reached again: it says itself what it is at.
    if (this.lostRunners.delete(session.id)) this.events.changed(session.id);
    this.slots.occupy(session.id);
    this.deps.tools.runnerAlive(session.id, session.generation, instance);
    // Before what it wrote is read: that may mark the conversation again.
    this.handOverDoubt(session, runner);
    for (const record of early) this.receive(session, runner, record);
    this.takeOpenRequests(session, link, instance, welcome);
    return runner;
  }

  /**
   * Ends the runner of this start, which is not of the harness asked for, and fails. Nothing was given to it. One that stays
   * is refused again at the next connection, and what is left of it is named.
   */
  private async refuseRunner(session: Session, instance: number, link: RunnerLink, closed: Promise<void>, actual: string | undefined): Promise<never> {
    // Also while it stays: what was started for this conversation's tools is not to be good any more.
    this.deps.tools.runnerEnded(session.id, instance);
    link.shutdown();
    // One that does not let go of the connection is not spoken to again. What a runner that did left behind is ended
    // the usual way (the user's stop).
    if (!await this.closedInTime(closed)) this.refused.add(`${session.id}/${instance}`);
    link.close();
    const running = (await this.waitUntilGone(session.id, RETIRE_TIMEOUT_MS)) ? null : await this.deps.host.whatRuns(session.id);
    if (running) throw processesLeft(session.harness, running.reason);
    throw new SessionError(409, actual === undefined ? 'agent_outdated' : 'harness_unsupported', `The runner of this conversation was not started as "${session.harness}": it was ended`);
  }

  /** False when the connection is still there after the wait. */
  private async closedInTime(closed: Promise<void>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = await Promise.race([closed.then(() => true), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), RETIRE_TIMEOUT_MS); })]);
    clearTimeout(timer);
    return ended;
  }

  /**
   * A runner that was told of the doubt holds it from then on, also when `claude` has listed its schedules since. One
   * from before (an agent not updated yet) dropped it: the mark stays, and what that means is said.
   */
  private handOverDoubt(session: Session, runner: LiveRunner): void {
    if (runner.features.includes(RUNNER_FEATURE_SCHEDULES_UNKNOWN)) return this.deps.sessions.setSchedulesUnknown(session.id, false);
    if (!session.schedulesUnknown) return;
    const turn = this.deps.turns.latest(session.id);
    if (!turn || turn.notices.some((notice) => notice.kind === 'schedules_uncounted')) return;
    this.deps.turns.addNotice(turn.id, { kind: 'schedules_uncounted' });
    this.events.changed(session.id);
  }

  /** Ending unasked with something scheduled: the mark keeps it listed and asked about. */
  private keepDoubt(sessionId: number, runner: LiveRunner): void {
    if (!runner.endAsked && hasSchedules(runner.work)) this.deps.sessions.setSchedulesUnknown(sessionId, true);
  }

  private receive(session: Session, runner: LiveRunner, record: OutputRecord): void {
    const { link } = runner;
    runner.lastUsedAt = Date.now();
    if (record.source === 'runner' && record.data.type === 'claude_exit') {
      runner.claudeExit = String(record.data.stderrTail ?? '');
      // Before it says that nothing is scheduled any more.
      this.keepDoubt(session.id, runner);
      this.deps.tools.runnerEnded(session.id, runner.instance);
    }
    // The conversation may have been removed with its project while its runner lived on.
    if (!this.deps.sessions.find(session.id)) return link.shutdown();
    if (this.deps.sessions.find(session.id)!.problem !== null) return;
    const { changed } = this.apply(session, record);
    if (this.deps.sessions.find(session.id)!.problem !== null) {
      link.shutdown(false);
    } else {
      link.ack(record.seq);
      this.sendAnswers(session, runner.instance, link);
    }
    // At the end of what was read of the past, what still waits for the user is said.
    if (changed || record.seq === runner.replayUntil) this.events.changed(session.id);
    this.resumeDeferred(session.id);
  }

  /**
   * Requests that wait at the runner and are not written down (the hub ended before it read them), then every answer claude
   * does not have yet: an answer is sent until the runner says it arrived.
   */
  private takeOpenRequests(session: Session, link: RunnerLink, instance: number, welcome: Welcome): void {
    const turnId = this.deps.turns.unfinished(session.id)[0]?.id ?? null;
    for (const data of welcome.openRequests) {
      for (const event of this.deps.readerOf(session.harness).events(data)) {
        if (event.kind === 'request') this.deps.requests.receive({ sessionId: session.id, generation: session.generation, runnerInstance: instance, turnId }, event);
      }
    }
    this.sendAnswers(session, instance, link);
    if (welcome.openRequests.length > 0) this.events.changed(session.id);
  }

  /**
   * The one place an answer goes to claude from, whoever wrote it (the user, or a rule of the conversation): allowing a tool
   * runs it, so nothing is sent while the gate is closed. It stays written down and is sent when the gate has opened.
   */
  private sendAnswers(session: Session, instance: number, link: RunnerLink): void {
    if (this.isBlocked) return;
    for (const { requestId, response } of this.deps.requests.unsent(session.id)) {
      // Written down before it goes: what the process was told is known even if the hub ends now.
      if (response.updatedPermissions) this.deps.requests.told(session.id, launchOf(session, instance));
      link.respond(requestId, response);
    }
  }

  private apply(session: Session, record: OutputRecord): { changed: boolean } {
    return applyRunnerRecord(this.deps, session, record);
  }
}

