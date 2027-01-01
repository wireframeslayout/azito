import { createHash } from 'crypto';
import { HubStoppingError } from './stopGate';
import { hasSchedules, scheduleNames } from '../../shared/sessionRunner/protocol';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import { chatWindowName } from '../../shared/resourceNames';
import type { CliCertainty } from './unreportedConversation';
import { asRecorded, conversationKey, forkOf, resumesConversation } from './startMode';
import type { ClaudeFolderOf } from './claudeFolder';
import { conversationHarness, hasTerminal, terminalOf } from './harness/conversationHarnesses';
import { SessionError, type Session } from './Session';
import type { ConversationTools } from './ConversationTools';
import type { UnseenHandback } from './unseenHandback';
import type { HandoffRecords } from './handoffRecords';
import type { SessionDelivery } from './SessionDelivery';
import { assertNoProblem, RunnerBusyError, type SessionRunners } from './SessionRunners';
import type { SessionRequests } from './requests/SessionRequests';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';
import { WindowLeftError, type ISessionTerminal, type TerminalWindow } from './terminal/ISessionTerminal';
import type { ServerConfig } from '../servers/Server';

export interface SessionHandoffDeps {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  requests: SessionRequests;
  runners: SessionRunners;
  delivery: SessionDelivery;
  terminal: ISessionTerminal;
  server(name: string): ServerConfig | null;
  /** Whether an application control setting of the hub's own machine refuses to run its misao (asked of Windows now). */
  appControlBlocksMisao(): Promise<boolean>;
  conversationExists(server: ServerConfig, session: Session): Promise<boolean>;
  tools: Pick<ConversationTools, 'handedBack' | 'cliAlive'>;
  claudeFolder: ClaudeFolderOf;
  records: HandoffRecords;
  unseen: UnseenHandback;
  /** Whether what is recorded of the CLI's conversation may be gone on with. */
  cliCertain: CliCertainty;
  changed(sessionId: number): void;
  warn(message: string): void;
}

export interface BackToChat {
  /** End the `claude` that has the conversation in the CLI window. */
  end: boolean;
  /** With `end`: the `running` of the refusal the person agreed to. What runs now must still be that. */
  endSeen: string | null;
  /** Which conversation to go on with, when the CLI moved to another one or did not say which it is in. */
  conversation: 'terminal' | 'chat' | null;
  /** The refusal's `seen`, given back: what the choice was made about (ID and folder); null when it gave none. */
  seen: string | null;
  /** Told right before a process is ended or the window closed: from then on a refusal has changed something. */
  ending?(): void;
}

/** The conversation to take over from the CLI. */
interface Follow {
  id: string;
  configDir: string;
}

/** What a choice about the CLI's conversation is made about: it changes when the ID or the folder does. */
export function seenToken(harnessSessionId: string, configDir: string | null): string {
  return createHash('sha256').update(conversationKey(harnessSessionId, configDir)).digest('hex').slice(0, 32);
}

/** A start time read twice may differ by this much for the same process (a clock that is corrected moves it); as for a runner's. */
const START_SLACK_MS = 5000;

/** What of a conversation an agreement to end is about. */
type EndedSession = Pick<Session, 'harness' | 'generation' | 'cliSessionId' | 'cliConfigDir'>;

const aboutOf = (session: EndedSession, window: TerminalWindow): string =>
  createHash('sha256').update(JSON.stringify([session.generation, window.windowId, session.cliSessionId, session.cliConfigDir])).digest('hex').slice(0, 32);

/** What an agreement to end is about: the turn of ownership, the conversation, and each `claude` that would be ended. */
function runningToken(session: EndedSession, window: TerminalWindow): string {
  return [aboutOf(session, window), ...window.claudes.map(({ pid, startMs }) => `${pid}-${startMs}`)].join('.');
}

/**
 * Whether every `claude` there now is one of those agreed to (one that has ended since does no harm). What else runs in the
 * window comes and goes, and is never ended: it is not part of this.
 */
function wasAgreed(token: string | null, session: EndedSession, window: TerminalWindow): boolean {
  const [about, ...shown] = (token ?? '').split('.');
  const agreed = shown.map((one) => one.split('-').map(Number));
  return about === aboutOf(session, window)
    && window.claudes.every(({ pid, startMs }) => agreed.some(([p, start]) => p === pid && Math.abs(start - startMs) <= START_SLACK_MS));
}

/** What stops ending the conversation's CLI in this window: another one there, or no agreement to what runs. */
export function assertMayEnd(session: EndedSession, window: TerminalWindow, back: Pick<BackToChat, 'end' | 'endSeen'>): void {
  const details = { windowId: window.windowId, processes: window.others, running: runningToken(session, window) };
  if (window.otherClaude) {
    const { programName } = conversationHarness(session.harness).processes;
    throw new SessionError(409, 'terminal_occupied', `Another ${programName} runs in the CLI window: end it there first`, details);
  }
  const agreed = back.end && wasAgreed(back.endSeen, session, window);
  if (!agreed && (window.claudes.length > 0 || window.others.length > 0)) {
    throw new SessionError(409, 'terminal_running', 'Something is still running in the CLI window: end it, or go back with `end` and this `running`', details);
  }
}

/** What of a conversation says whether what the CLI had may be gone on with. */
type FollowedSession = Pick<Session, 'cliOpened' | 'cliSessionId' | 'cliConfigDir' | 'harnessSessionId' | 'configDir'>;

/** What to take over from the CLI, or null to go on with the chat's own. Rejects when the user has to say. */
export function followCli(session: FollowedSession, back: Pick<BackToChat, 'conversation' | 'seen'>, defaultConfigDir: string, certain: boolean): Follow | null {
  if (!session.cliOpened) return null;
  const theirs = session.cliSessionId;
  const seen = theirs === null ? null : seenToken(theirs, session.cliConfigDir);
  const answered = back.conversation !== null && back.seen === seen;
  const theirFolder = session.cliConfigDir;
  // A conversation is its ID and its folder: without both it is not known to be anything, the chat's own included.
  if (theirs === null || theirFolder === null || !certain) {
    if (answered && back.conversation === 'chat') return null;
    throw new SessionError(409, 'conversation_unknown', 'Which conversation the CLI is in, or where it is kept, is not known: go on with the chat\'s own?', theirs === null ? { seen } : { harnessSessionId: theirs, seen });
  }
  if (theirs === session.harnessSessionId && asRecorded(session, theirFolder, defaultConfigDir) === session.configDir) return null;
  if (!answered) {
    throw new SessionError(409, 'conversation_changed', 'The CLI is in another conversation now (after /clear or a resume): choose which one the chat goes on with', { harnessSessionId: theirs, seen });
  }
  return back.conversation === 'terminal' ? { id: theirs, configDir: theirFolder } : null;
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** How long, and how often, a window is looked at again for what ends right after its CLI. */
const LEFTOVER_WAIT_MS = 5000;
const LEFTOVER_LOOK_MS = 250;

/**
 * Hands a conversation between the chat and a CLI window, so that only one of them can write to it. Each step leaves a
 * state both directions can start from, wherever the hub or a command fails: the chat's process is ended and seen to be
 * gone before the conversation is the CLI's, and the CLI's before it is the chat's again. Who is still there is told by
 * the same rules as before any start (`IRunnerHost.whatRuns`): `claude` carries the conversation's ID.
 */
export class SessionHandoff {
  private readonly opening = new Set<number>();

  constructor(private readonly deps: SessionHandoffDeps) {}

  /**
   * Opens the conversation in a CLI window; the one it already has is answered when it is still there. `endSchedules`:
   * the person was told what of the schedules goes on in the CLI and agreed.
   */
  toTerminal(sessionId: number, endSchedules: boolean): Promise<{ windowId: number }> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      this.deps.runners.assertNotBlocked();
      const session = this.require(sessionId);
      // Refused before the conversation changes hands.
      terminalOf(session.harness);
      const server = this.serverOf(session);
      let scheduled = false;
      if (session.owner === 'cli') {
        const bound = await this.bind(session, server);
        const open = bound.windowId === null ? null : await this.deps.terminal.find(server, bound.windowId, bound.harness, this.idsOf(bound));
        if (open) return { windowId: open.windowId };
      } else {
        await this.deps.delivery.catchUp(session);
        this.assertNothingLeft(this.require(sessionId));
        this.assertForkChecked(this.require(sessionId));
        scheduled = this.assertSchedulesAgreed(this.require(sessionId), endSchedules);
      }
      await this.deps.runners.assertMayRun(this.require(sessionId));
      await this.endChatProcess(sessionId);
      // What the runner wrote on its way out; nothing may have begun while it ended.
      await this.deps.runners.drainFile(this.require(sessionId));
      if (session.owner === 'chat') this.assertNothingLeft(this.require(sessionId));
      // What the CLI does with them is not seen: after the way back they are not known until a runner lists them.
      if (scheduled) this.deps.sessions.setSchedulesUnknown(sessionId, true);
      return this.open(sessionId, server, scheduled);
    });
  }

  /** Takes the conversation back into the chat. */
  toChat(sessionId: number, back: BackToChat): Promise<void> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      let session = this.require(sessionId);
      if (session.owner === 'chat') return;
      if (!hasTerminal(session.harness)) {
        await this.deps.unseen.assertNothingLeft(session, this.serverOf(session));
        return this.deps.unseen.handBack(sessionId);
      }
      // Before the window is touched: what follows reads the conversation as its harness keeps it.
      const terminal = terminalOf(session.harness);
      const server = this.serverOf(session);
      session = await this.bind(session, server);
      const { folder } = await terminal.folderOf(this.deps, server);
      // Asked before anything is ended.
      let certain = await this.deps.cliCertain(server, session);
      session = this.require(sessionId);
      followCli(session, back, folder, certain);
      if (session.windowId !== null) await this.leaveWindow(server, session, back);
      // Another terminal may have it open, or a window that is gone may have left `claude` behind.
      await this.deps.runners.assertNoOtherProcess(sessionId);
      // Read again, now that the CLI has ended: what it said meanwhile (`/clear`) is asked about, not dropped.
      certain = await this.deps.cliCertain(server, this.require(sessionId));
      session = this.require(sessionId);
      const next = followCli(session, back, folder, certain);
      if (next) await this.takeOver(server, session, next, folder);
      await this.noteSchedulesOfCli(server, sessionId);
      this.deps.sessions.setOwner(sessionId, 'chat', null);
      this.deps.tools.handedBack(sessionId);
      this.deps.changed(sessionId);
    });
  }

  /** Whether this hub is making the conversation's CLI window at this moment. */
  isOpening(sessionId: number): boolean {
    return this.opening.has(sessionId);
  }

  /** Whether a `claude` runs in the CLI window the conversation has: `toChat` refuses that without `end`. Reads only. */
  async hasClaudeInWindow(sessionId: number): Promise<boolean> {
    const session = this.require(sessionId);
    if (session.owner !== 'cli' || session.windowId === null || !hasTerminal(session.harness)) return false;
    const window = await this.deps.terminal.find(this.serverOf(session), session.windowId, session.harness, this.idsOf(session));
    return window !== null && (window.claudes.length > 0 || window.otherClaude);
  }

  /** After a start of the hub. Rejects when its CLI window cannot be looked for: the periodic look tries again. */
  async recover(sessionId: number): Promise<void> {
    await this.deps.delivery.exclusive(sessionId, () => this.look(sessionId));
  }

  /** The periodic look; nothing while something else is being done with the conversation. */
  async watchWindow(sessionId: number): Promise<void> {
    await this.deps.delivery.ifFree(sessionId, async () => {
      await this.look(sessionId);
      return true;
    });
  }

  /**
   * Notes whether the window of a conversation the CLI has is there, looking it up by name when its making was not seen to
   * the end. Rejects when that cannot be told, and what was noted before stays.
   */
  private async look(sessionId: number): Promise<void> {
    let session = this.require(sessionId);
    if (session.owner !== 'cli') return;
    // Its expiry only: whether a key is good is asked of the noted state.
    this.deps.tools.cliAlive(sessionId, session.generation);
    const server = this.serverOf(session);
    session = await this.bind(session, server);
    const there = session.windowId !== null && await this.deps.terminal.exists(server, session.windowId);
    this.deps.sessions.setWindowState(sessionId, there ? null : 'cli_window_gone');
  }

  private async bind(session: Session, server: ServerConfig): Promise<Session> {
    if (session.owner !== 'cli' || session.windowId !== null || session.cliWindow === null || session.cliOpened) return session;
    const windowId = await this.deps.terminal.locate(session, server, session.cliWindow);
    if (windowId === null) return session;
    this.deps.sessions.setWindow(session.id, windowId);
    return this.require(session.id);
  }

  /** Stopped only while it is doing nothing, as for any restart of it: a refusal keeps the conversation with the chat. */
  private async endChatProcess(sessionId: number): Promise<void> {
    try {
      if (this.deps.runners.get(sessionId)) await this.deps.runners.endForRestart(sessionId);
    } catch (err) {
      if (err instanceof RunnerBusyError) throw new SessionError(409, 'busy', 'The agent is working: wait, or stop it first');
      throw err;
    }
    await this.deps.runners.assertNoOtherProcess(sessionId);
  }

  /**
   * Not before a fork was seen to go on from its reply: the CLI would start one that has no file as a new, empty
   * conversation, and what is typed there would be taken for the source's next message by that check.
   */
  private assertForkChecked(session: Session): void {
    if (forkOf(session)?.verified !== false) return;
    if (this.deps.turns.recent(session.id, 100).some((turn) => turn.state === 'completed')) {
      throw new SessionError(409, 'fork_unchecked', 'It cannot be told yet whether this fork went on from the reply asked for');
    }
    throw new SessionError(409, 'fork_not_started', 'Send a message first: this fork has not taken over the conversation yet');
  }

  /** `scheduled`: something was scheduled in the process of the chat that was ended for this. */
  private async open(sessionId: number, server: ServerConfig, scheduled: boolean): Promise<{ windowId: number }> {
    const current = this.require(sessionId);
    const resume = resumesConversation(current, await this.deps.conversationExists(server, current));
    if (resume) this.deps.sessions.markSeen(sessionId, current);
    // Not when its window is made again: what the CLI wrote before that is its doing too.
    if (current.owner === 'chat') this.deps.sessions.setCliRecordOffset(sessionId, resume ? await this.deps.records.end(server, current) : 0, current);
    // The gate may have closed while the runner ended.
    this.deps.runners.assertNotBlocked();
    const name = `${chatWindowName(sessionId)}-${this.require(sessionId).generation}`;
    // Written down before the window is made.
    this.deps.sessions.setOwner(sessionId, 'cli', name);
    this.deps.sessions.setWindowState(sessionId, 'cli_opening');
    this.opening.add(sessionId);
    let windowId: number | null = null;
    try {
      await this.deps.terminal.open(this.require(sessionId), server, resume, name, (id) => {
        windowId = id;
        this.deps.sessions.setWindow(sessionId, id);
      });
    } catch (err) {
      // Nothing is written: the window's name is on record, and the next start looks for it.
      if (err instanceof HubStoppingError) throw err;
      if (err instanceof WindowLeftError) {
        // Written down or not: an unwritten one is looked for by name.
        if (windowId !== null) this.deps.sessions.setWindowState(sessionId, null);
        // The window is still the conversation's: going back to the chat clears it.
        this.deps.changed(sessionId);
        this.deps.warn(`[sessions] conversation ${sessionId}: its CLI could not be started and the window is still there: ${err.message}`);
        throw new SessionError(502, 'terminal_failed', 'The CLI could not be started and its window is still there: go back to the chat to clear it', windowId === null ? {} : { windowId });
      }
      // No window is left: the chat has it again. A window made a second time had a CLI before it.
      if (current.owner === 'cli') await this.noteSchedulesOfCli(server, sessionId);
      const latest = scheduled ? this.deps.turns.latest(sessionId) : null;
      if (latest) this.deps.turns.addNotice(latest.id, { kind: 'schedules_stopped' });
      this.deps.sessions.setOwner(sessionId, 'chat', null);
      this.deps.tools.handedBack(sessionId);
      this.deps.changed(sessionId);
      this.deps.warn(`[sessions] conversation ${sessionId}: it could not be opened in a CLI window: ${reasonOf(err)}`);
      if (err instanceof MuxDriverUnavailableError) throw await this.muxRefusal(server, err);
      if (err instanceof SessionError) throw err; // it says why in words for the user
      throw new SessionError(502, 'terminal_failed', 'The CLI window could not be opened (see the hub log)');
    } finally {
      this.opening.delete(sessionId);
    }
    this.deps.sessions.setWindowState(sessionId, null);
    this.deps.changed(sessionId);
    return { windowId: windowId! };
  }

  /**
   * Why the window could not be made. That Windows refuses the program is often known only by asking: a daemon that does not
   * answer says the same whatever stopped it.
   */
  private async muxRefusal(server: ServerConfig, err: MuxDriverUnavailableError): Promise<SessionError> {
    let blocked = err.reason === 'app_control_blocked';
    if (!blocked && err.kind === 'misao' && server.type === 'local') {
      blocked = await this.deps.appControlBlocksMisao().catch((probe: unknown) => {
        this.deps.warn(`[sessions] whether Windows refuses to run misao could not be told: ${reasonOf(probe)}`);
        return false;
      });
    }
    return blocked
      ? new SessionError(502, 'app_control_blocked', new MuxDriverUnavailableError(err.kind, 'app_control_blocked').message)
      : new SessionError(502, 'mux_unavailable', err.message);
  }

  /**
   * What started the CLI may end a moment after it (cmd.exe after a `.cmd` shim on Windows): where nothing else ran in the
   * window, it is given that moment before the window is taken to be in use.
   */
  private async lookAfterEnding(server: ServerConfig, session: Session, before: TerminalWindow): Promise<TerminalWindow | null> {
    const deadline = Date.now() + LEFTOVER_WAIT_MS;
    for (;;) {
      const after = await this.deps.terminal.find(server, before.windowId, session.harness, this.idsOf(session));
      if (!after || after.others.length === 0 || before.others.length > 0 || Date.now() >= deadline) return after;
      await new Promise((resolve) => setTimeout(resolve, LEFTOVER_LOOK_MS));
    }
  }

  /**
   * Ends what has the conversation in the window, and closes the window only when nothing else runs in it. What is not the
   * conversation's is never ended.
   */
  private async leaveWindow(server: ServerConfig, session: Session, back: BackToChat): Promise<void> {
    const window = await this.deps.terminal.find(server, session.windowId!, session.harness, this.idsOf(session));
    if (!window) return;
    assertMayEnd(session, window, back);
    if (window.claudes.length > 0) {
      back.ending?.();
      await this.deps.terminal.end(server, session.harness, window.claudes, this.idsOf(session));
    }
    const after = window.claudes.length > 0 ? await this.lookAfterEnding(server, session, window) : window;
    if (after && after.others.length === 0 && after.claudes.length === 0) {
      back.ending?.();
      await this.deps.terminal.close(server, after.windowId);
    }
  }

  private async takeOver(server: ServerConfig, session: Session, next: Follow, defaultConfigDir: string): Promise<void> {
    const configDir = asRecorded(session, next.configDir, defaultConfigDir);
    // What had a file in the CLI keeps that known in the chat.
    const written = await this.deps.conversationExists(server, { ...session, harnessSessionId: next.id, configDir });
    const taken = next.id === session.harnessSessionId
      ? !this.deps.sessions.moveConfigDir(session.id, configDir)
      : !this.deps.sessions.changeConversation(session.id, session.harnessSessionId, next.id, configDir);
    if (taken) throw new SessionError(409, 'conversation_taken', 'The conversation the CLI is in belongs to another chat: go on with this chat\'s own');
    if (written) this.deps.sessions.markSeen(session.id, { harnessSessionId: next.id, configDir });
  }

  /**
   * A schedule the CLI made comes back with the next start, which would not know to stay for it: the record says whether
   * there may be one. `cliRecordOffset` is 0 for another conversation than the one handed over.
   */
  private async noteSchedulesOfCli(server: ServerConfig, sessionId: number): Promise<void> {
    const session = this.require(sessionId);
    if (session.schedulesUnknown) return;
    const from = session.cliRecordOffset;
    // One that was never written has nothing in it.
    if (from === 0 && !resumesConversation(session, await this.deps.conversationExists(server, session))) return;
    if (from !== null && !await this.deps.records.mayHaveSchedules(server, session, from)) return;
    this.deps.sessions.setSchedulesUnknown(session.id, true);
  }

  private idsOf(session: Session): string[] {
    return [...this.deps.sessions.conversationIds(session.id), ...(session.cliSessionId ? [session.cliSessionId] : [])];
  }

  /** Nothing of the chat is dropped by handing over: what is waiting or running is said, and the user deals with it. */
  private assertNothingLeft(session: Session): void {
    assertNoProblem(session);
    const { turns, requests, runners } = this.deps;
    if (turns.undelivered(session.id).length > 0) throw new SessionError(409, 'earlier_pending', 'A message has not been delivered yet');
    if (requests.hasWaiting(session.id)) throw new SessionError(409, 'waiting_input', 'A question or permission request is waiting: answer it first');
    const { selfTurn, background } = runners.work(session.id);
    if (selfTurn !== null || turns.unfinished(session.id).length > 0) throw new SessionError(409, 'busy', 'The agent is working: wait, or stop it first');
    if (background.length > 0) {
      throw new SessionError(409, 'background_running', 'Background tasks are still running: wait for them, or stop them first', { tasks: background.map((task) => task.description) });
    }
  }

  /** Asked last: the other refusals are not for the person to agree to. Whether anything is scheduled. */
  private assertSchedulesAgreed(session: Session, agreed: boolean): boolean {
    const scheduled = this.deps.runners.schedulesOf(session);
    if (!hasSchedules(scheduled)) return false;
    if (agreed) return true;
    throw new SessionError(409, 'schedules_active', 'Something is scheduled: confirm with `endSchedules`', { schedules: scheduleNames(scheduled.schedules) });
  }

  private serverOf(session: Session): ServerConfig {
    const server = this.deps.server(session.serverName);
    if (!server) throw new SessionError(404, 'server_not_found', 'Server not found');
    return server;
  }

  private require(sessionId: number): Session {
    const session = this.deps.sessions.find(sessionId);
    if (!session) throw new SessionError(404, 'session_not_found', 'No such conversation');
    if (session.archivedAt) throw new SessionError(409, 'archived', 'This conversation is archived');
    return session;
  }
}
