import { randomUUID } from 'crypto';
import { stripReferenceBlock, type ComposedMessage } from '@azito/shared';
import type { ResourceUnavailable } from '../servers/resources/ResourceGuard';
import type { ServerConfig } from '../servers/Server';
import type { Answer, RequestView } from './requests/PendingRequest';
import type { HeldReply, SessionRequests } from './requests/SessionRequests';
import { RunnerUnreachableError } from './host/RunnerLink';
import { RUNNER_FEATURE_TITLE, hasSchedules, scheduleNames, type RunnerWork } from '../../shared/sessionRunner/protocol';
import type { NewConversationThread, ThreadConversations } from '../threads/ThreadConversations';
import { addToThread } from './addToThread';
import type { ConversationTools } from './ConversationTools';
import { titleFromMessage, titleSourceOf } from './conversationTitle';
import type { AppliedSettings } from './appliedSettings';
import { NEW_CONVERSATION_HARNESS, conversationHarness, findConversationHarness, hasTerminal } from './harness/conversationHarnesses';
import { SessionError, type CommandState, type Effort, type ForkSource, type LastResult, type PermissionMode, type Session, type SessionTurn, type TurnKind, type TurnState } from './Session';
import type { SessionDelivery } from './SessionDelivery';
import { removeStopped } from './removeStopped';
import { assertChatHasIt, assertNoProblem, type SessionRunners } from './SessionRunners';
import type { IRunnerHost } from './host/IRunnerHost';
import type { SessionSettings, SqliteSessionRepository } from './SqliteSessionRepository';
import { hashBody, type SqliteTurnRepository } from './SqliteTurnRepository';
import { assertTrusted, type StartLocationPolicy } from './StartLocationPolicy';
import type { LaunchId } from './host/RunnerDirectory';

const TURNS_SHOWN = 100;
/** The first messages a generated title is asked for: greetings may get none, so the next message tries again. */
const TITLE_ASKS_UP_TO = 3;
const HALT_LOOK_MS = 100;
const CATCH_UP_WAIT_MS = 10_000;
const CATCH_UP_LOOK_MS = 100;
const HALT_ASK_AGAIN_MS = 1000;
/** `claude` begins a turn of its own some 50 ms after background work ends: stopped is what stays quiet for longer. */
const HALT_SETTLE_MS = 500;

/** `waiting`: a question or permission request is for the user. `background`: only background tasks of the agent run. */
/** `unreachable`: a runner may be working on a server the hub cannot reach just now. */
export type SessionActivity = 'idle' | 'running' | 'waiting' | 'background' | 'needs_resolution' | 'unreachable';

export function sessionActivityOf(state: { unresolved: boolean; unreachable: boolean; waiting: boolean; running: boolean; background: boolean }): SessionActivity {
  return state.unresolved ? 'needs_resolution' : state.unreachable ? 'unreachable' : state.waiting ? 'waiting' : state.running ? 'running' : state.background ? 'background' : 'idle';
}

/** Where a forked conversation came from, as a screen shows it. */
export interface ForkedFrom {
  /** Null once the source's row is gone. */
  sessionId: number | null;
  number: number;
  title: string | null;
  state: 'open' | 'archived' | 'deleted';
  entryUuid: string;
  /** The conversation it was forked from. */
  sourceConversationId: string;
  /** The conversation that was forked: after `/clear` the row has another one. */
  conversationId: string;
  /** Not seen yet to have gone on from the reply: the file may not hold what was taken over. */
  pending: boolean;
  /** False: an earlier version started it as an empty conversation. */
  carried: boolean;
}

export interface SessionView extends Omit<Session, 'cliConfigDir' | 'cliWindow' | 'cliOpened' | 'cliRecordOffset' | 'seenConversations' | 'windowState' | 'titleSource' | 'forkedFromSessionId' | 'forkSource' | 'forStep' | 'noFileTools' | 'lastResult' | 'schedulesLeft'> {
  forkedFrom: ForkedFrom | null;
  /** Whether it can be opened in a CLI window: its harness has one in this version. */
  hasTerminal: boolean;
  /** Numbers of windows that name this conversation too (it was taken from them). */
  formerNumbers: number[];
  /** Windows it was the last chat to be open in (by the order the chats were made). */
  leftWindows: number[];
  activity: SessionActivity;
  applied: AppliedSettings | null;
  /** The state of the latest message, for a list to show what went wrong. Null before the first one. */
  lastTurn: TurnState | null;
  /** Which message that is and when it ended (UTC; null while it has not), so that a screen can tell one ending from the next. */
  lastTurnId: number | null;
  lastTurnEndedAt: string | null;
  background: RunnerWork['background'];
  schedules: RunnerWork['schedules'];
  schedulesUnknown: boolean;
}

export interface SessionDetail {
  session: SessionView;
  turns: (SessionTurn & { text: string | null })[];
  requests: RequestView[];
  conversations: { harnessSessionId: string; endedAt: string }[];
  /** The conversations forked from replies of this one. */
  forks: { sessionId: number; number: number; title: string | null; entryUuid: string; archived: boolean }[];
}

export interface CreateSessionInput {
  projectId: number;
  serverName: string;
  cwd: string | null;
  taskId: number | null;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  /** For a workflow step, under this name. */
  step?: { title: string; writes: boolean };
  /** With `taskId` null: the thread to make along with the conversation. */
  newThread?: NewConversationThread;
  /** The sender's ID: the same one makes one conversation. */
  requestId?: string;
}

/** Where a conversation stands with one of its messages: what a workflow step waits on. */
export interface SessionProgress {
  number: number;
  /** The message's turn; null before it is written down. */
  turn: { state: TurnState; reason: string | null } | null;
  /** In a turn: a message's or one of its own. */
  working: boolean;
  background: boolean;
  scheduled: boolean;
  lastResult: LastResult | null;
  /** The first question or permission request that waits for the user. */
  requestId: number | null;
}

export interface SendResult {
  turn: SessionTurn;
  /** True when this ID had been accepted before: nothing was sent again. */
  duplicate: boolean;
  resourceCheckSkipped: ResourceUnavailable | null;
}

export interface SessionServiceDeps {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  requests: SessionRequests;
  runners: SessionRunners;
  delivery: SessionDelivery;
  host: IRunnerHost;
  locations: StartLocationPolicy;
  /** The same check, remembered for a few seconds: for the file search only. */
  searchLocations: Pick<StartLocationPolicy, 'resolve'>;
  tools: ConversationTools;
  /** The harness's configuration folder on the hub's machine; null: its default. */
  configDir: string | null;
  threads: Pick<ThreadConversations, 'add' | 'archiveOne'>;
  /** A conversation's archiving changed its thread. */
  threadChanged(threadId: number): void;
  /** The message with what its `@W-` references name added, or why it cannot be sent. */
  composeReferences(text: string, sessionId: number): ComposedMessage;
  /** A cut-off answer of a confirmation goes on as the message `to`; called in the transaction that writes it down. */
  answerContinued(from: string, to: string): void;
  isUnreachable(sessionId: number): boolean;
  changed(sessionId: number): void;
  warn(message: string): void;
}

/** Errors of a request whose runner is not there to take it. */
const isRunnerGone = (err: unknown): boolean => (
  err instanceof RunnerUnreachableError || (err instanceof SessionError && (err.code === 'runner_unreachable' || err.code === 'unconfirmed_processes'))
);

/** Runs what touches the runner alone, or at once for a caller that holds the conversation already. */
type Alone = <T>(work: () => Promise<T>) => Promise<T>;

const alreadyAlone: Alone = (work) => work();

/** Whether `work` settled before `deadline`; rejects as it does when it settled in time. */
async function answeredBy(deadline: number, work: Promise<unknown>): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())); });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

const CUT_OFF = 'Check the conversation and the working tree for what was already done, do not repeat it, and carry on.';
const ANSWER_CUT_OFF = `\n\nThe work on this message was cut off. ${CUT_OFF}`;

const continuation = (text: string): string => `The work on my previous message was cut off. ${CUT_OFF} My previous message was:\n\n${text}`;

/** An answer is told apart by how its text begins: what says it was cut off comes after it, once. */
const answerContinuation = (text: string): string => (text.endsWith(ANSWER_CUT_OFF) ? text : `${text}${ANSWER_CUT_OFF}`);

export class SessionService {
  constructor(private readonly deps: SessionServiceDeps) {}

  list(filter: { projectId?: number; archived: boolean }): SessionView[] {
    return this.deps.sessions.list(filter).filter((session) => !session.forStep).map((session) => this.view(session));
  }

  progress(id: number, commandId: string): SessionProgress {
    const session = this.require(id);
    const work = this.deps.runners.work(id);
    const turn = this.deps.turns.turnOfCommand(commandId);
    return {
      number: session.number,
      turn: turn && { state: turn.state, reason: turn.reason },
      // While it is not known what a lost runner was doing, the conversation is not taken to be at rest.
      working: work.selfTurn !== null || this.deps.turns.unfinished(id).length > 0 || this.deps.runners.isLost(id),
      background: work.background.length > 0,
      scheduled: hasSchedules(work),
      lastResult: session.lastResult,
      requestId: this.deps.requests.list(id).find((request) => request.state === 'open')?.id ?? null,
    };
  }

  /** Why the chat cannot go on with the conversation at all, or null. */
  absence(id: number): 'gone' | 'archived' | 'in_terminal' | null {
    const session = this.deps.sessions.find(id);
    if (!session) return 'gone';
    if (session.archivedAt) return 'archived';
    return session.owner === 'chat' ? null : 'in_terminal';
  }

  /** Takes in what the runner has written so far, waiting a bounded time for what it wrote while no hub read it. */
  async catchUp(id: number): Promise<void> {
    await this.deps.delivery.reconcile(id);
    const deadline = Date.now() + CATCH_UP_WAIT_MS;
    while (this.deps.runners.isReplaying(id) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, CATCH_UP_LOOK_MS));
  }

  /** Whether a message can still go to this conversation, now or after its current work. */
  usable(id: number): boolean {
    const session = this.deps.sessions.find(id);
    return session !== null && !session.archivedAt && session.owner === 'chat' && !session.problem && !session.schedulesLeft
      && !this.deps.turns.unresolved(id);
  }

  /**
   * Stops all a conversation is doing and resolves once none of it has been there for `HALT_SETTLE_MS`: its turns (its own
   * too) and its background work are stopped, and its process is ended when that does not do it within `graceMs`, when
   * the runner does not answer in that time, or when something is scheduled in it. Rejects when it cannot be ended, or
   * with what a request to stop failed with. With `stop_pending` when a message is still on its way after `graceMs`: it is
   * stopped once that is through, before anything sent after this call. One the chat no longer has (archived, or open in a
   * terminal) is left alone.
   */
  async halt(id: number, graceMs: number): Promise<void> {
    if (!this.hasToHalt(id)) return;
    const deadline = Date.now() + graceMs;
    // A message on its way has no turn to be seen yet: what is at this conversation now is let finish first. The place taken
    // here is kept for the stop if that takes too long, so that what is sent from now on stays behind it.
    const through = this.deps.delivery.exclusive(id, async () => {
      if (Date.now() >= deadline && this.hasToHalt(id)) await this.stopAll(id, Date.now() + graceMs, alreadyAlone);
    });
    if (!(await answeredBy(deadline, through))) return this.stopOncePassed(id, through);
    await this.stopAll(id, deadline, (work) => this.deps.delivery.exclusive(id, work));
  }

  /**
   * Ends the process of a conversation that does nothing: it keeps its folder open, which Windows then does not remove.
   * One at work is left alone, and the next message starts a process again.
   */
  async release(id: number): Promise<void> {
    await this.releaseConversation(id, false);
  }

  /** Releases a completed step's idle conversation only when no scheduled work or open request needs it. */
  async releaseAfterStep(id: number): Promise<void> {
    await this.releaseConversation(id, true);
  }

  private async releaseConversation(id: number, keepConversationWork: boolean): Promise<void> {
    if (!this.hasToHalt(id) || !this.deps.runners.get(id)) return;
    await this.deps.delivery.exclusive(id, async () => {
      // Looked at again: another release may have ended it while this one waited.
      if (!this.deps.runners.get(id) || this.isBusy(id)) return;
      if (keepConversationWork) {
        const work = this.deps.runners.work(id);
        if (hasSchedules(work) || this.deps.requests.list(id).some((request) => request.state === 'open')) return;
      }
      await this.deps.runners.endForRestart(id);
      await this.deps.delivery.catchUp(this.require(id));
    });
  }

  private hasToHalt(id: number): boolean {
    const session = this.deps.sessions.find(id);
    return session !== null && !session.archivedAt && session.owner === 'chat';
  }

  private async stopAll(id: number, deadline: number, alone: Alone): Promise<void> {
    // What a lost runner was doing may still be going on: only stopping it finds out.
    const atWork = (): boolean => this.isBusy(id) || this.deps.runners.isLost(id);
    let unanswered = false;
    let failure: unknown = null;
    let quietSince: number | null = null;
    let askedAt = 0;
    while (!unanswered) {
      if (atWork()) {
        quietSince = null;
        if (Date.now() >= deadline) break;
        if (Date.now() - askedAt >= HALT_ASK_AGAIN_MS) {
          askedAt = Date.now();
          try {
            unanswered = !(await answeredBy(deadline, this.askToStop(id, alone)));
          } catch (err) {
            // A runner that went away meanwhile: what it left is looked at again.
            if (!isRunnerGone(err)) failure ??= err;
          }
        }
      } else {
        if (hasSchedules(this.deps.runners.work(id))) break;
        quietSince ??= Date.now();
        if (Date.now() - quietSince >= HALT_SETTLE_MS) break;
        // A turn that begins now is stopped at once.
        askedAt = 0;
      }
      await new Promise((resolve) => setTimeout(resolve, HALT_LOOK_MS));
    }
    const work = this.deps.runners.work(id);
    // `claude` brings these back when the conversation is resumed: it is not to be gone on with by another step.
    if (work.schedulesUnknown || work.schedules.some((schedule) => schedule.survivesRestart)) this.deps.sessions.markSchedulesLeft(id);
    if (unanswered || atWork() || hasSchedules(work)) await this.endProcess(id, unanswered ? alreadyAlone : alone);
    if (failure !== null) throw failure;
  }

  /**
   * A message is still on its way (its runner being started, say): no process yet does not mean stopped. It is stopped
   * when that is through, and the caller is told that it cannot be said to be stopped now.
   */
  private async stopOncePassed(id: number, through: Promise<void>): Promise<never> {
    void through.catch((err: unknown) => {
      this.deps.warn(`[sessions] conversation ${id} could not be stopped: ${err instanceof Error ? err.message : String(err)}`);
    });
    // A runner that holds the message without answering is let go of.
    await this.retireOrDrop(id);
    throw new SessionError(409, 'stop_pending', 'A message is still on its way: the conversation cannot be said to be stopped yet');
  }

  private async retireOrDrop(id: number): Promise<void> {
    try {
      await this.deps.runners.retire(id);
    } catch (err) {
      // Its connection goes all the same, so that what waits on it for an answer lets the conversation go.
      this.deps.runners.drop(id);
      throw err;
    }
  }

  private async askToStop(id: number, alone: Alone): Promise<void> {
    await alone(() => this.interruptHeld(id));
    for (const task of this.deps.runners.work(id).background) await alone(() => this.stopBackgroundHeld(id, task.id));
  }

  /** A caller that does not wait for what holds the conversation (it got no answer) passes `alreadyAlone`. */
  private async endProcess(id: number, alone: Alone): Promise<void> {
    await alone(async () => {
      await this.retireOrDrop(id);
      await this.endOrphan(this.require(id));
      await this.deps.runners.assertNoOtherProcess(id);
    });
  }

  hasBackground(id: number): boolean {
    return this.deps.runners.work(id).background.length > 0;
  }

  detail(id: number): SessionDetail {
    const session = this.require(id);
    return {
      session: this.view(session),
      // The text of a message that is not answered yet, so that every screen can show what is waiting (it is dropped afterwards).
      turns: this.deps.turns.recent(id, TURNS_SHOWN).map((turn) => ({
        // Also the message of a fork that was cut off before it could take it: it is shown to be sent again elsewhere.
        ...turn, text: turn.state === 'accepted' || turn.state === 'running' || turn.reason === 'fork_incomplete' ? this.writtenText(turn.commandId) : null,
      })),
      requests: this.deps.requests.list(id),
      conversations: this.deps.sessions.conversations(id).map(({ harnessSessionId, endedAt }) => ({ harnessSessionId, endedAt })),
      forks: this.deps.sessions.forksOf(id).map((fork) => ({
        sessionId: fork.id, number: fork.number, title: fork.title, entryUuid: fork.forkSource!.entryUuid, archived: fork.archivedAt !== null,
      })),
    };
  }

  /** A waiting message as its sender wrote it. */
  private writtenText(commandId: string): string | null {
    const body = this.deps.turns.command(commandId)?.body;
    return body == null ? null : stripReferenceBlock(body);
  }

  /** One conversation as the list shows it. */
  summary(id: number): SessionView {
    return this.view(this.require(id));
  }

  activitiesOf(ids: number[]): Map<number, SessionActivity> {
    const turns = this.deps.turns.activitySignals(ids);
    const waiting = this.deps.requests.waitingForUserOf(ids);
    return new Map(ids.map((id) => {
      const work = this.deps.runners.work(id);
      const turn = turns.get(id)!;
      return [id, sessionActivityOf({ unresolved: turn.unresolved, unreachable: this.deps.isUnreachable(id), waiting: waiting.has(id), running: work.selfTurn !== null || turn.unfinished, background: work.background.length > 0 })];
    }));
  }

  /** Which conversation's files are the conversation's now, and on which machine. */
  transcriptOf(id: number): Pick<Session, 'harness' | 'harnessSessionId' | 'serverName' | 'configDir'> {
    const { harness, harnessSessionId, serverName, configDir } = this.require(id);
    return { harness, harnessSessionId, serverName, configDir };
  }

  /**
   * The user's answer to a question or permission request. Taken once; sent until claude has it. `held`: the answer was
   * held first (null: given directly).
   */
  answer(sessionId: number, requestId: number, answer: Answer, held: HeldReply | null): Promise<{ request: RequestView }> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      // Before any refusal: the same held answer given again is in, whatever has become of the conversation since.
      if (held && this.deps.requests.holds(sessionId, requestId, held.answerId)) return { request: this.deps.requests.one(sessionId, requestId) };
      // An answer is sent to the agent like a message: one that could never get there is not taken.
      conversationHarness(this.requireChat(sessionId).harness);
      this.deps.runners.assertNotBlocked();
      // A runner that is gone expires its requests first: an answer is not taken for one nobody can be given.
      await this.deps.delivery.catchUp(this.require(sessionId));
      this.deps.requests.answer(sessionId, requestId, answer, held);
      await this.deps.delivery.catchUp(this.require(sessionId));
      this.deps.changed(sessionId);
      return { request: this.deps.requests.one(sessionId, requestId) };
    });
  }

  async create(input: CreateSessionInput): Promise<SessionView> {
    const { requestId, newThread, ...asked } = input;
    // What the sender chose: the settings may differ when it is sent again, the place may not.
    const createRequest = requestId === undefined ? undefined
      : { id: requestId, asked: JSON.stringify([asked.projectId, asked.serverName, asked.cwd, asked.taskId, ...(newThread ? [newThread.projectId, newThread.title, ...(newThread.issueReference ? [newThread.issueReference] : [])] : [])]) };
    // Ahead of looking for the place: another one is refused as that, also when it does not exist.
    if (createRequest) this.madeBy(createRequest);
    const location = await this.deps.locations.resolve(input.projectId, input.serverName, input.cwd);
    assertTrusted(this.deps.sessions, input.projectId, location.server.name, location.root);
    // And again after the last wait: of two that come at once, the second finds what the first wrote.
    const made = createRequest && this.madeBy(createRequest);
    if (made) return this.madeAgain(made, input);
    this.deps.runners.assertFolderStays(location.server.name, location.cwd);
    const place = { threadId: input.taskId, projectId: input.projectId, forStep: input.step !== undefined, newThread };
    const session = addToThread(this.deps.threads, place, (threadId) => this.deps.sessions.create({
      ...asked,
      createRequest,
      taskId: threadId,
      serverName: location.server.name,
      cwd: location.cwd,
      harness: NEW_CONVERSATION_HARNESS.name,
      harnessSessionId: randomUUID(),
      // The hub's setting names a folder of the hub's machine only.
      configDir: location.server.type === 'local' ? this.deps.configDir : null,
    }));
    this.deps.changed(session.id);
    return this.view(session);
  }

  /** The conversation this request made before. One that asked for another place is told which one that made. */
  private madeBy({ id, asked }: { id: string; asked: string }): Session | null {
    const before = this.deps.sessions.findByCreateRequest(id);
    if (!before) return null;
    if (before.asked !== asked) {
      throw new SessionError(409, 'id_reused', 'This request ID already made another conversation', { sessionId: before.session.id });
    }
    return before.session;
  }

  /**
   * The answer to a request sent again. A conversation nothing was said to takes what is asked for this time, so that it does
   * not start with a permission the user has since changed; one with a message is left as it is.
   */
  private madeAgain({ id }: Session, { model, effort, permissionMode }: CreateSessionInput): Promise<SessionView> {
    return this.deps.delivery.exclusive(id, async () => {
      const session = this.require(id);
      if (session.archivedAt) {
        throw new SessionError(409, 'request_archived', 'The conversation this request made is archived', { sessionId: id });
      }
      if (session.owner !== 'chat' || this.deps.turns.latest(id)) return this.view(session);
      return this.applySettings(session, { model, effort, permissionMode });
    });
  }

  /** The user's answer to "do you trust this folder?". `path` is the folder that was shown. */
  async trust(projectId: number, serverName: string, path: string): Promise<void> {
    const location = await this.deps.locations.resolve(projectId, serverName, null);
    if (!(await this.deps.locations.isSameFolder(location.server, path, location.root))) {
      throw new SessionError(409, 'folder_moved', 'The project folder is not the one that was shown', { path: location.root });
    }
    this.deps.sessions.trust(projectId, location.server.name, location.root);
  }

  /**
   * Accepts a message once per ID: what was accepted before goes first, then it is written down and sent. `calledOff`: its
   * sender no longer wants it, which is looked at until the moment it is written down; it then rejects with the signal's reason.
   */
  send(sessionId: number, message: { id: string; text: string; kind: TurnKind }, calledOff?: AbortSignal): Promise<SendResult> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      // Before any refusal: a message that was written down is answered as that, whatever has become of the conversation
      // since. A sender takes a refusal to mean that nothing has its message.
      const known = this.duplicateOf(sessionId, message);
      if (known) return { turn: known, duplicate: true, resourceCheckSkipped: null };
      // Ahead of every refusal that passes with time: a sender stops trying only for one that does not.
      conversationHarness(this.require(sessionId).harness);
      this.requireChat(sessionId);
      this.deps.runners.assertNotBlocked();
      this.deps.runners.assertProjectOpen(this.require(sessionId).projectId);
      await this.deps.delivery.catchUp(this.require(sessionId));
      const session = this.require(sessionId);
      assertNoProblem(session);
      if (this.deps.turns.unresolved(sessionId)) {
        throw new SessionError(409, 'needs_resolution', 'A message was cut off: choose whether to continue it first');
      }
      // Before `assertSendable`, which may end a runner: a refused message changes nothing.
      const body = message.kind === 'typed' ? this.withReferences(sessionId, message.text) : message.text;
      const skipped = await this.assertSendable(session);
      if (this.deps.turns.undelivered(sessionId).length > 0) {
        throw new SessionError(409, 'earlier_pending', 'An earlier message has not been delivered yet');
      }
      // The place it has just been given may be that of what was stopped along with it.
      calledOff?.throwIfAborted();
      this.record(session, message.id, body, message.kind, message.text);
      await this.deps.delivery.deliver(session, message.id);
      this.askForTitle(sessionId, message);
      return { turn: this.deps.turns.turnOfCommand(message.id)!, duplicate: false, resourceCheckSkipped: skipped };
    });
  }

  /** The turn a command ID started, or null when it has none. */
  turnOfCommand(commandId: string): SessionTurn | null {
    return this.deps.turns.turnOfCommand(commandId);
  }

  /** The delivery state of a command: recorded or sent until the runner takes it, then received. */
  commandState(commandId: string): CommandState | null {
    return this.deps.turns.command(commandId)?.state ?? null;
  }

  /** Whether a command ID is the notice of a message from another conversation. */
  isNoticeTurn(commandId: string): boolean {
    return this.deps.turns.isNoticeTurn(commandId);
  }

  /**
   * Stops the turn the agent is in (a message's or its own); the conversation and its process stay. With `only`, nothing but
   * that message's turn is stopped.
   */
  interrupt(sessionId: number, only?: string): Promise<{ interrupted: boolean }> {
    return this.deps.delivery.exclusive(sessionId, () => this.interruptHeld(sessionId, only));
  }

  private async interruptHeld(sessionId: number, only?: string): Promise<{ interrupted: boolean }> {
    await this.deps.delivery.catchUp(this.requireChat(sessionId));
    const session = this.require(sessionId);
    const runner = await this.deps.runners.attach(session);
    // Ending what a lost runner left behind ends the whole conversation, not one message.
    if (!runner) return { interrupted: only === undefined && await this.stopWithoutRunner(session) };
    const unfinished = this.deps.turns.unfinished(sessionId);
    if (only !== undefined && !unfinished.some((turn) => turn.commandId === only)) return { interrupted: false };
    // What claude is at: a message held back (never given to it) is not it.
    const given = unfinished.find((turn) => this.deps.turns.command(turn.commandId)!.state === 'received');
    const target = only ?? (unfinished.find((turn) => turn.state === 'running') ?? given)?.commandId ?? runner.work.selfTurn ?? unfinished[0]?.commandId ?? null;
    if (target === null) return { interrupted: false };
    const id = randomUUID();
    this.deps.turns.record({ id, sessionId, generation: session.generation, kind: 'interrupt', body: null, targetCommandId: target, runnerInstance: runner.instance });
    await this.deps.delivery.interrupt(session, this.deps.turns.command(id)!);
    return { interrupted: this.deps.turns.command(id)!.state === 'received' };
  }

  /** The user has checked the processes a start was refused for: the launches the refusal named are closed. */
  confirmStopped(sessionId: number, launches: LaunchId[]): Promise<{ confirmed: true }> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      this.requireOpen(sessionId);
      if (!await this.deps.host.confirmStopped(sessionId, launches)) {
        throw new SessionError(409, 'nothing_to_confirm', 'These launches are not what stops a start now: nothing was confirmed');
      }
      await this.deps.delivery.catchUp(this.require(sessionId));
      this.deps.changed(sessionId);
      return { confirmed: true as const };
    });
  }

  /** Stops one background task of the agent. */
  stopBackground(sessionId: number, taskId: string): Promise<{ stopped: boolean }> {
    return this.deps.delivery.exclusive(sessionId, () => this.stopBackgroundHeld(sessionId, taskId));
  }

  private async stopBackgroundHeld(sessionId: number, taskId: string): Promise<{ stopped: boolean }> {
    const runner = await this.deps.runners.attach(this.requireChat(sessionId));
    if (!runner) {
      await this.deps.runners.assertNoOtherProcess(sessionId);
      return { stopped: false };
    }
    if (!runner.work.background.some((task) => task.id === taskId)) return { stopped: false };
    const receipt = await runner.link.command({ id: randomUUID(), kind: 'stop_task', taskId });
    return { stopped: receipt.outcome === 'delivered' };
  }

  /** Whether a step's conversation is given the tools that write files, from the next start of `claude` on. */
  setStepFileTools(sessionId: number, writes: boolean): void {
    this.deps.sessions.setNoFileTools(sessionId, !writes);
  }

  /** Settings take effect at the next start of `claude`: an idle one is ended now, a working or scheduled one before a message. */
  update(sessionId: number, change: Partial<SessionSettings>): Promise<SessionView> {
    return this.deps.delivery.exclusive(sessionId, async () => this.applySettings(this.requireOpen(sessionId), change));
  }

  private async applySettings(session: Session, change: Partial<SessionSettings>): Promise<SessionView> {
    const sessionId = session.id;
    const settings: SessionSettings = {
      title: change.title === undefined ? session.title : change.title,
      model: change.model === undefined ? session.model : change.model,
      effort: change.effort === undefined ? session.effort : change.effort,
      permissionMode: change.permissionMode ?? session.permissionMode,
    };
    this.deps.sessions.update(sessionId, settings);
    const updated = this.require(sessionId);
    // The permission does not wait for a new start where the running `claude` can take it.
    await this.deps.runners.syncPermissionMode(updated);
    const runner = this.deps.runners.get(sessionId);
    const stale = runner !== null && runner.launchSignature !== conversationHarness(updated.harness).settings.signature(updated);
    if (stale && !this.isBusy(sessionId) && !hasSchedules(this.deps.runners.work(sessionId))) await this.deps.runners.retire(sessionId);
    this.deps.changed(sessionId);
    return this.view(updated);
  }

  archive(sessionId: number, endSchedules: boolean): Promise<void> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.requireChat(sessionId);
      await this.deps.delivery.catchUp(session);
      const work = this.deps.runners.work(sessionId);
      if (this.deps.turns.unfinished(sessionId).length > 0 || work.selfTurn !== null) throw new SessionError(409, 'busy', 'Stop the conversation before archiving it');
      if (work.background.length > 0) throw new SessionError(409, 'background_running', 'Stop the background work before archiving');
      const scheduled = this.deps.runners.schedulesOf(session);
      if (!endSchedules && hasSchedules(scheduled)) {
        throw new SessionError(409, 'schedules_active', 'Archiving stops what is scheduled: confirm with `endSchedules`', { schedules: scheduleNames(scheduled.schedules) });
      }
      let threadId: number | null = null;
      await removeStopped(this.deps, sessionId, () => {
        threadId = this.deps.threads.archiveOne(sessionId, () => this.deps.sessions.archive(sessionId));
      });
      if (threadId !== null) this.deps.threadChanged(threadId);
    });
  }

  /** The user's choice for a broken turn: go on with it (a new message that says so), or leave it. */
  resolve(sessionId: number, turnId: number, choice: { action: 'continue'; id: string } | { action: 'end' }): Promise<{ turn: SessionTurn | null }> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.requireChat(sessionId);
      const turn = this.deps.turns.turn(sessionId, turnId);
      if (!turn) throw new SessionError(404, 'turn_not_found', 'No such turn');
      if (turn.state !== 'broken' || turn.resolution !== null) throw new SessionError(409, 'not_broken', 'There is nothing to decide about this turn');
      if (choice.action === 'end') {
        this.deps.turns.resolve(turnId, 'ended');
        this.deps.changed(sessionId);
        return { turn: null };
      }
      const text = this.deps.turns.command(turn.commandId)!.body!;
      if (this.deps.turns.command(choice.id)) throw new SessionError(409, 'id_reused', 'This message ID was used before');
      await this.assertSendable(session);
      this.deps.turns.transaction(() => {
        this.deps.turns.resolve(turnId, 'continued');
        const next = turn.kind === 'answer' ? answerContinuation(text) : continuation(text);
        this.record(session, choice.id, next, turn.kind, next);
        if (turn.kind === 'answer') this.deps.answerContinued(turn.commandId, choice.id);
      });
      await this.deps.delivery.deliver(session, choice.id);
      return { turn: this.deps.turns.turnOfCommand(choice.id)! };
    });
  }

  /** The machine and folder of a conversation, checked as a start would check them. */
  async searchLocation(id: number): Promise<{ server: ServerConfig; cwd: string }> {
    return this.deps.runners.locate(this.requireOpen(id), this.deps.searchLocations);
  }

  /**
   * Asks the runner for a title after the message reached `claude`; never waits and never fails the send. A message that
   * is delivered later (the runner could not be reached just now) asks for none: the next message does.
   */
  private askForTitle(sessionId: number, message: { id: string; text: string; kind: TurnKind }): void {
    if (message.kind !== 'typed') return;
    if (this.deps.turns.command(message.id)?.state !== 'received') return;
    if (this.deps.turns.countTypedTurns(sessionId) > TITLE_ASKS_UP_TO) return;
    if (this.deps.sessions.find(sessionId)?.titleSource !== 'first_message') return;
    const runner = this.deps.runners.get(sessionId);
    if (!runner || !runner.features.includes(RUNNER_FEATURE_TITLE)) return;
    try {
      runner.link.title(randomUUID(), titleSourceOf(message.text));
    } catch {
      // The connection went away just then: the name stays as it is, and the message was delivered all the same.
    }
  }

  private withReferences(sessionId: number, text: string): string {
    const composed = this.deps.composeReferences(text, sessionId);
    if ('text' in composed) return composed.text;
    const { status, code, error, numbers } = composed.refusal;
    throw new SessionError(status, code, error, { numbers });
  }

  /** `written` is what the sender wrote, without what the hub added to `body`: a resend is compared with it. */
  private record(session: Session, id: string, body: string, kind: TurnKind, written: string): void {
    // A notice never names a conversation; the first message the user writes names it, even when a notice came first.
    if (kind === 'typed' && !this.deps.turns.hasTypedTurn(session.id)) {
      const title = titleFromMessage(written);
      if (title !== null) this.deps.sessions.nameIfUnnamed(session.id, title);
    }
    this.deps.turns.record({ id, sessionId: session.id, generation: session.generation, kind: 'user', body, written, turnKind: kind });
    this.deps.sessions.touch(session.id);
    this.deps.changed(session.id);
  }

  private duplicateOf(sessionId: number, message: { id: string; text: string; kind: TurnKind }): SessionTurn | null {
    const command = this.deps.turns.command(message.id);
    if (!command) return null;
    const turn = this.deps.turns.turnOfCommand(message.id)!;
    if (command.sessionId !== sessionId || command.bodyHash !== hashBody(message.text) || turn.kind !== message.kind) {
      throw new SessionError(409, 'id_reused', 'This message ID was used for another message');
    }
    return turn;
  }

  /** Refuses before anything is written down, so that the sender still has the message. */
  private async assertSendable(session: Session): Promise<ResourceUnavailable | null> {
    conversationHarness(session.harness);
    const runner = await this.deps.runners.attach(session);
    if (runner) {
      // A runner that is there says nothing about a `claude` a user started on the same conversation in a terminal.
      const other = await this.deps.host.openElsewhere(session.id);
      if (other) throw new SessionError(409, 'open_elsewhere', `This conversation is open somewhere else: ${other.reason}`);
    }
    if (runner) await this.deps.runners.syncPermissionMode(session);
    if (runner && this.deps.runners.isCurrent(runner, session)) return null;
    if (runner && this.isBusy(session.id)) {
      throw new SessionError(409, 'settings_pending', 'The settings changed: send after the agent has finished (stop background work that does not end)');
    }
    if (runner) await this.deps.runners.replace(session);
    else await this.deps.runners.assertNoOtherProcess(session.id);
    return (await this.deps.runners.assertMayStart(session)).skipped;
  }

  private isBusy(sessionId: number): boolean {
    const { selfTurn, background } = this.deps.runners.work(sessionId);
    return selfTurn !== null || background.length > 0 || this.deps.turns.unfinished(sessionId).length > 0;
  }

  /**
   * Ends what a lost runner left. Its turns are decided by what the runner wrote, except for a harness this version does
   * not have: nothing reads that, so they are closed here, by the user's stop, or they would keep it from being archived.
   */
  private async stopWithoutRunner(session: Session): Promise<boolean> {
    const ended = await this.endOrphan(session);
    if (findConversationHarness(session.harness)) return ended;
    return this.closeUnread(session.id) || ended;
  }

  private closeUnread(sessionId: number): boolean {
    for (const command of this.deps.turns.undelivered(sessionId)) if (command.kind === 'interrupt') this.deps.turns.expire(command.id);
    const open = this.deps.turns.unfinished(sessionId);
    for (const turn of open) this.deps.turns.finish(turn.commandId, 'interrupted', 'harness_unsupported');
    const expired = this.deps.requests.expireAll(sessionId, 'harness_unsupported');
    if (open.length === 0 && !expired) return false;
    this.deps.changed(sessionId);
    return true;
  }

  /** A claude whose runner is gone cannot be told to stop: it is ended. */
  private async endOrphan(session: Session): Promise<boolean> {
    if (!(await this.deps.host.isRunning(session.id))) return false;
    const ended = await this.deps.host.endOrphans(session.id).catch((err: unknown) => this.sayWhatIsLeft(session.id, err));
    if (!ended) await this.deps.runners.assertNoOtherProcess(session.id);
    await this.deps.runners.waitUntilGone(session.id);
    await this.deps.delivery.catchUp(session);
    return true;
  }

  /**
   * An agent put back to a version without the harness ends nothing of it. What is left is named, so that it can be ended
   * by hand (the conversation can be archived then).
   */
  private async sayWhatIsLeft(sessionId: number, err: unknown): Promise<never> {
    if (!(err instanceof SessionError) || err.code !== 'harness_unsupported') throw err;
    const running = await this.deps.host.whatRuns(sessionId);
    if (!running) throw err;
    throw new SessionError(409, 'harness_processes_left', `${err.message}. ${running.reason}. End it by hand: the conversation can then be archived`,
      { reason: running.reason });
  }

  private require(id: number): Session {
    const session = this.deps.sessions.find(id);
    if (!session) throw new SessionError(404, 'session_not_found', 'No such conversation');
    return session;
  }

  private requireOpen(id: number): Session {
    const session = this.require(id);
    if (session.archivedAt) throw new SessionError(409, 'archived', 'The conversation is archived');
    return session;
  }

  private requireChat(id: number): Session {
    const session = this.requireOpen(id);
    assertChatHasIt(session);
    return session;
  }

  private forkedFrom(sourceId: number | null, fork: ForkSource | null): ForkedFrom | null {
    if (!fork) return null;
    const source = sourceId === null ? null : this.deps.sessions.find(sourceId);
    return {
      sessionId: source?.id ?? null,
      number: fork.number,
      title: source ? source.title : fork.title,
      state: !source ? 'deleted' : source.archivedAt ? 'archived' : 'open',
      entryUuid: fork.entryUuid,
      sourceConversationId: fork.harnessSessionId,
      conversationId: fork.target,
      pending: !fork.verified,
      carried: !fork.notCarried,
    };
  }

  private view(session: Session): SessionView {
    const { selfTurn, background } = this.deps.runners.work(session.id);
    const { schedules, schedulesUnknown } = this.deps.runners.schedulesOf(session);
    const activity = sessionActivityOf({
      unresolved: this.deps.turns.unresolved(session.id) !== null,
      unreachable: this.deps.isUnreachable(session.id),
      waiting: this.deps.requests.isWaitingForUser(session.id),
      running: selfTurn !== null || this.deps.turns.unfinished(session.id).length > 0,
      background: background.length > 0,
    });
    const { cliConfigDir: _dir, cliWindow: _window, cliOpened: _opened, seenConversations: _seen, windowState: _windowState, titleSource: _titleSource, cliRecordOffset: _cliRecordOffset, forkedFromSessionId, forkSource, forStep: _forStep, noFileTools: _noFileTools, lastResult: _lastResult, schedulesLeft: _schedulesLeft, ...shown } = session;
        const runner = this.deps.runners.get(session.id);
    const applied = runner ? conversationHarness(session.harness).settings.applied(runner.launchSignature) : null;
    const latest = this.deps.turns.latest(session.id);
    return { ...shown, hasTerminal: hasTerminal(session.harness), forkedFrom: this.forkedFrom(forkedFromSessionId, forkSource), formerNumbers: this.deps.sessions.forwardedWindowsOf(session.id), leftWindows: this.deps.sessions.leftWindowsOf(session.id), activity, background, schedules, schedulesUnknown, applied, lastTurn: latest?.state ?? null, lastTurnId: latest?.id ?? null, lastTurnEndedAt: latest?.endedAt ?? null };
  }
}
