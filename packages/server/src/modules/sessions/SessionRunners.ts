import type { OutputRecord } from '../../shared/sessionRunner/protocol';
import type { RunnerDirRef } from '../../shared/sessionRunner/sessionFiles';
import { requestIdOf } from '../../shared/sessionRunner/records';
import { ResourceExhaustedError, type ResourceGuard, type ResourceUnavailable } from '../servers/resources/ResourceGuard';
import type { ServerConfig } from '../servers/Server';
import type { IRunnerHost } from './host/IRunnerHost';
import { RunnerUnreachableError, type RunnerLink, type RunnerLinkHandlers, type Welcome } from './host/RunnerLink';
import { applyRunnerRecord } from './applyRunnerRecord';
import { buildClaudeArgs, launchSignature } from './claudeArgs';
import type { RequestAnswerer } from './refuseRequest';
import { SessionError, type Session } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';
import type { StartLocationPolicy } from './StartLocationPolicy';

export const MAX_RUNNERS = 8;
const CONNECT_TIMEOUT_MS = 30_000;
const CONNECT_POLL_MS = 100;
const RETIRE_TIMEOUT_MS = 15_000;

export interface RunnerEvents {
  /** Turns of a conversation changed. */
  changed(sessionId: number): void;
  /** Text the agent is writing now; not stored. */
  partial(sessionId: number, data: Record<string, unknown>): void;
  /** The connection to a conversation's runner ended. */
  lost(sessionId: number): void;
}

export interface SessionRunnersDeps {
  host: IRunnerHost;
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  locations: StartLocationPolicy;
  resourceGuard: ResourceGuard;
  /** Whether the harness already has a file for this conversation on the server. Rejects when that cannot be told. */
  conversationExists(server: ServerConfig, session: Session): Promise<boolean>;
  answerRequest: RequestAnswerer;
  maxRunners: number;
}

export interface LiveRunner {
  link: RunnerLink;
  launchSignature: string;
  closed: Promise<void>;
  /** What `claude` left on stderr when it ended; null while it has not. */
  claudeExit: string | null;
}

const ref = (session: Session): RunnerDirRef => ({ sessionId: session.id, sessionGeneration: session.generation });
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The hub's connections to the session runners. A runner is started in one place only (`start`), so that every condition
 * on starting an agent is checked there. The caller serializes the calls for one conversation.
 */
export class SessionRunners {
  private readonly live = new Map<number, LiveRunner>();
  private events: RunnerEvents = { changed: () => {}, partial: () => {}, lost: () => {} };

  constructor(private readonly deps: SessionRunnersDeps) {}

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
    if (session.runnerInstance === 0) return null;
    try {
      return await this.connect(session, session.runnerInstance);
    } catch (err) {
      if (err instanceof RunnerUnreachableError) return null;
      throw err;
    }
  }

  /**
   * The runner to send to: the connected one, or a new start. A runner started with other settings is ended first. A
   * runner that is still a process but does not answer is never replaced: two would write into one conversation.
   */
  async ensure(session: Session): Promise<LiveRunner> {
    const current = await this.attach(session);
    if (current && current.launchSignature === launchSignature(session)) return current;
    if (current) await this.retire(session.id);
    else if (session.runnerInstance > 0 && await this.deps.host.isRunning(ref(session), session.runnerInstance)) {
      throw new SessionError(409, 'runner_unreachable', 'The process of this conversation is running but does not answer. It was not started a second time.');
    }
    return this.start(session);
  }

  /** What is checked before a runner is started. Asked before a message is accepted, so that a refusal is an answer. */
  async assertMayStart(session: Session): Promise<{ server: ServerConfig; skipped: ResourceUnavailable | null }> {
    if (this.live.size >= this.deps.maxRunners) {
      throw new SessionError(409, 'too_many_conversations', `${this.deps.maxRunners} conversations are running already`);
    }
    const location = await this.deps.locations.resolve(session.projectId, session.serverName, session.cwd);
    if (!this.deps.sessions.isTrusted(session.projectId, location.server.name, location.root)) {
      throw new SessionError(409, 'trust_required', 'The project folder has not been trusted yet', { path: location.root });
    }
    if (location.cwd !== session.cwd) throw new SessionError(409, 'folder_moved', 'The folder of this conversation now resolves to another place');
    const status = await this.deps.resourceGuard.check(location.server);
    if (!status.ok) throw new ResourceExhaustedError(location.server.name, status);
    return { server: location.server, skipped: status.skipped };
  }

  /** Ends a runner and waits until its connection is closed. */
  async retire(sessionId: number): Promise<void> {
    const runner = this.live.get(sessionId);
    if (!runner) return;
    runner.link.shutdown();
    const timer = new AbortController();
    const timeout = new Promise<never>((_, reject) => {
      const handle = setTimeout(() => reject(new SessionError(409, 'runner_still_running', 'The process of this conversation did not end')), RETIRE_TIMEOUT_MS);
      timer.signal.addEventListener('abort', () => clearTimeout(handle));
    });
    try {
      await Promise.race([runner.closed, timeout]);
    } finally {
      timer.abort();
    }
  }

  /** Drops the connections without ending the runners (the hub is going away). */
  close(): void {
    this.events = { changed: () => {}, partial: () => {}, lost: () => {} };
    for (const { link } of this.live.values()) link.close();
    this.live.clear();
  }

  /** Reads what runners left in the file while nobody was connected. */
  drainFile(session: Session): void {
    for (const record of this.deps.host.readOutput(ref(session), this.deps.turns.cursor(session.id, session.generation))) {
      this.apply(session, record);
    }
  }

  private async start(session: Session): Promise<LiveRunner> {
    const { server } = await this.assertMayStart(session);
    this.drainFile(session);
    const resume = await this.deps.conversationExists(server, session);
    const instance = this.deps.sessions.nextRunnerInstance(session.id);
    await this.deps.host.launch({
      ref: ref(session),
      instance,
      cwd: session.cwd,
      args: buildClaudeArgs(session, resume),
      configDir: session.configDir,
      launchSignature: launchSignature(session),
    });
    return this.connectStarted(session, instance);
  }

  private async connectStarted(session: Session, instance: number): Promise<LiveRunner> {
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    for (;;) {
      try {
        return await this.connect(session, instance);
      } catch (err) {
        if (!(err instanceof RunnerUnreachableError)) throw err;
        // It wrote who it is and is gone: `claude` could not be started, or ended at once.
        const ended = this.deps.host.hasStarted(ref(session), instance) && !(await this.deps.host.isRunning(ref(session), instance));
        if (ended || Date.now() > deadline) return this.failedStart(session);
        await sleep(CONNECT_POLL_MS);
      }
    }
  }

  private failedStart(session: Session): never {
    const records = this.deps.host.readOutput(ref(session), this.deps.turns.cursor(session.id, session.generation));
    const exit = records.find((r) => r.source === 'runner' && r.data.type === 'claude_exit');
    this.drainFile(session);
    const detail = String(exit?.data.stderrTail ?? '') || this.deps.host.errorText(ref(session));
    throw new SessionError(502, 'start_failed', `Claude Code did not start: ${detail || 'the runner did not answer'}`);
  }

  private async connect(session: Session, instance: number): Promise<LiveRunner> {
    let onClosed = (): void => {};
    const closed = new Promise<void>((resolve) => { onClosed = resolve; });
    let runner: LiveRunner | null = null;
    const early: OutputRecord[] = [];
    const handlers: RunnerLinkHandlers = {
      onRecord: (record) => (runner ? this.receive(session, runner, record) : early.push(record)),
      onPartial: (data) => this.events.partial(session.id, data),
      onClose: () => {
        onClosed();
        if (this.live.get(session.id) !== runner) return;
        this.live.delete(session.id);
        this.events.lost(session.id);
      },
    };
    const afterSeq = this.deps.turns.cursor(session.id, session.generation);
    const { link, welcome } = await this.deps.host.connect(ref(session), instance, afterSeq, handlers);
    runner = { link, closed, launchSignature: welcome.launchSignature, claudeExit: null };
    this.live.set(session.id, runner);
    for (const record of early) this.receive(session, runner, record);
    this.answerOpenRequests(link, welcome);
    return runner;
  }

  private receive(session: Session, runner: LiveRunner, record: OutputRecord): void {
    const { link } = runner;
    if (record.source === 'runner' && record.data.type === 'claude_exit') runner.claudeExit = String(record.data.stderrTail ?? '');
    // The conversation may have been removed with its project while its runner lived on.
    if (!this.deps.sessions.find(session.id)) return link.shutdown();
    const { changed } = this.apply(session, record);
    if (record.source === 'claude' && requestIdOf(record.data)) link.respond(requestIdOf(record.data)!, this.deps.answerRequest(record.data));
    link.ack(record.seq);
    if (changed) this.events.changed(session.id);
  }

  /** Requests that were recorded while the answer did not reach the runner (the hub ended in between). */
  private answerOpenRequests(link: RunnerLink, welcome: Welcome): void {
    for (const request of welcome.openRequests) link.respond(String(request.request_id), this.deps.answerRequest(request));
  }

  private apply(session: Session, record: OutputRecord): { changed: boolean } {
    return applyRunnerRecord(this.deps.turns, session, record);
  }
}

