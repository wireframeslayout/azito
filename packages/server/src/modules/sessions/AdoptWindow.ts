// Takes the conversation a terminal window has into a chat. Everything is checked before anything is touched; then it is
// written down as a conversation open in the CLI and taken back the way any is (`SessionHandoff.toChat`), so that a hub
// that stops in between leaves a conversation the user can go on with.
import { formatWindowId } from '@azito/shared';
import type { KeyedMutex } from '../../shared/keyedMutex';
import type { ServerConfig } from '../servers/Server';
import type { ThreadConversations } from '../threads/ThreadConversations';
import { TranscriptAgentOutdatedError } from '../transcripts/sources/AgentTranscriptSource';
import type { BackgroundTasks, TranscriptSource } from '../transcripts/sources/TranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import type { VisibleInput } from '../transcripts/chatInputGuard';
import type { ClaudeReport, IWindowRepository, Window } from '../windows/Window';
import { addToThread } from './addToThread';
import type { ClaudeFolderOf } from './claudeFolder';
import { SessionError, type PermissionMode, type Session } from './Session';
import { assertMayEnd, followCli, type BackToChat, type SessionHandoff } from './SessionHandoff';
import { FIRST_GENERATION, type SqliteSessionRepository } from './SqliteSessionRepository';
import { asRecorded, conversationKey } from './startMode';
import { lastMessageOf } from './lastMessage';
import { assertTrusted, type StartLocationPolicy } from './StartLocationPolicy';
import type { ConversationHarness } from './harness/ConversationHarness';
import { claudeHarness } from './harness/claudeHarness';
import { HubStoppingError } from './stopGate';
import type { AskedSession } from './unreportedConversation';
import { assertCliIdle, START_SLACK_MS } from './terminal/cliBusy';
import type { InspectedClaude, ISessionTerminal, WindowInspection } from './terminal/ISessionTerminal';

/** Only a Claude Code window can be moved: what is read of its terminal is Claude Code's. */
const WINDOW_HARNESS: ConversationHarness = claudeHarness;

export interface AdoptWindowDeps {
  sessions: SqliteSessionRepository;
  windows: Pick<IWindowRepository, 'findById' | 'findByServer' | 'findClaudeReports'>;
  server(name: string): ServerConfig | null;
  terminal: Pick<ISessionTerminal, 'inspect' | 'find'>;
  locations: Pick<StartLocationPolicy, 'resolve'>;
  threads: Pick<ThreadConversations, 'add' | 'takeBack'>;
  conversationExists(server: ServerConfig, conversation: Pick<Session, 'harness' | 'configDir' | 'harnessSessionId'>): Promise<boolean>;
  transcriptSourceProvider: TranscriptSourceProvider;
  claudeFolder: ClaudeFolderOf;
  /** The hub's own configuration folder setting, which a new chat on this machine is written down with. */
  localConfigDir: string | null;
  handoff: Pick<SessionHandoff, 'toChat'>;
  /** Whether a conversation about to be written down is the one the window's CLI is in. */
  cliCertain(server: ServerConfig, session: AskedSession): Promise<boolean>;
  assertNotBlocked(): void;
  assertServerReady(server: ServerConfig, harness: ConversationHarness): Promise<void>;
  /** A question the hub knows to be waiting in the window. */
  hasPendingQuestion(windowId: number): boolean;
  mutex: KeyedMutex;
  changed(sessionId: number): void;
  warn(message: string): void;
}

export interface MoveRequest extends Omit<BackToChat, 'ending'> {
  projectId: number;
  permissionMode: PermissionMode;
  /** The `fingerprint` of the input the person was told of; null when they were told of none. */
  draft: string | null;
}

export interface MovePreview {
  /** Why it cannot be moved now; null when it can be tried. */
  refusal: ({ code: string; error: string } & Record<string, unknown>) | null;
  draft: VisibleInput | null;
  /** What tells the user which conversation would be moved. */
  conversation: { title: string | null; lastMessage: string | null } | null;
}

/** What was found about a window that may be moved. */
interface Movable {
  window: Window;
  server: ServerConfig;
  conversationId: string;
  /** As the CLI reported it, and as the row writes it. */
  reportedDir: string;
  configDir: string | null;
  cwd: string;
  draft: VisibleInput | null;
  lastMessage: string | null;
}

function startOf(claude: InspectedClaude): number {
  if (claude.startMs === null) throw new SessionError(409, 'window_unreadable', 'When the Claude Code in the window started cannot be told');
  return claude.startMs;
}

/**
 * Whether the running `claude` made this report. A report that names its process is told by it: the start time of a
 * listed process is reckoned from how long it has run, which drifts from the clock the report was stamped with. One from
 * an older harness can only be told by time, and is refused when in doubt.
 */
function saidBy(claude: InspectedClaude, report: ClaudeReport): boolean {
  if (report.pane !== claude.pane) return false;
  return report.claude ? claude.pids.includes(report.claude.pid) : report.atMs >= startOf(claude) - START_SLACK_MS;
}

const taken = (session: Session): SessionError => (
  new SessionError(409, 'conversation_taken', 'This conversation is a chat already', { sessionId: session.id, archived: session.archivedAt !== null })
);

export class AdoptWindow {
  private readonly moving = new Set<number>();

  constructor(private readonly deps: AdoptWindowDeps) {}

  /** Whether pressing "chat" on this window moves it (a Claude Code window), or only changes what is shown. */
  movable(window: Window): boolean {
    const server = this.deps.server(window.serverName);
    if (!server || (server.type !== 'local' && server.type !== 'agent') || server.isolationIntent) return false;
    if (window.ownerType !== 'project' || window.taskId !== null || this.deps.sessions.isCliWindow(window.id)) return false;
    return window.workerType === 'claude' || (window.workerType === null && this.deps.windows.findClaudeReports(window.id).length > 0);
  }

  /** Looks only: nothing is ended or written. */
  async preview(windowId: number, projectId: number): Promise<MovePreview> {
    try {
      const { window, draft, lastMessage } = await this.check(windowId, projectId);
      return { refusal: null, draft, conversation: { title: window.labelSource === 'user' ? window.label : null, lastMessage } };
    } catch (err) {
      if (!(err instanceof SessionError)) throw err;
      return { refusal: { code: err.code, error: err.message, ...err.details }, draft: null, conversation: null };
    }
  }

  /** Whether this window's conversation is being moved now. */
  isMoving(windowId: number): boolean {
    return this.moving.has(windowId);
  }

  /** The conversation's ID in the chat. A refusal after something was ended carries `sessionId`: the row stays. */
  move(windowId: number, request: MoveRequest): Promise<number> {
    return this.deps.mutex.withLock(`adopt:${windowId}`, async () => {
      this.moving.add(windowId);
      try {
        return await this.moveLocked(windowId, request);
      } finally {
        this.moving.delete(windowId);
      }
    });
  }

  private async moveLocked(windowId: number, request: MoveRequest): Promise<number> {
    this.deps.assertNotBlocked();
    const found = await this.check(windowId, request.projectId);
    // What is typed there is lost by the move: only what was shown.
    if ((found.draft?.fingerprint ?? null) !== request.draft) throw new SessionError(409, 'draft_changed', 'What is typed in the terminal is not what was shown');
    await this.assertGoesOn(found, request);
    const session = this.writeDown(found, request);
    this.deps.changed(session.id);
    let ended = false;
    const { end, endSeen, conversation, seen } = request;
    try {
      await this.deps.handoff.toChat(session.id, { end, endSeen, conversation, seen, ending: () => { ended = true; } });
    } catch (err) {
      // A stopping hub writes nothing: the next one finds it as a conversation the CLI has.
      if (err instanceof HubStoppingError) throw err;
      if (!ended) this.deps.threads.takeBack(session.id, () => this.deps.sessions.remove(session.id));
      this.deps.changed(session.id);
      if (!ended) throw err;
      throw this.keptRefusal(session.id, err);
    }
    return session.id;
  }

  /**
   * What `toChat` would refuse before it ends anything, asked before a row is written so that a refusal does not use up a
   * number. `toChat` asks it again.
   */
  private async assertGoesOn({ window, server, conversationId, reportedDir, configDir, cwd }: Movable, request: MoveRequest): Promise<void> {
    // As the row will be written (`createInCli`).
    const written = {
      id: 0, harness: WINDOW_HARNESS.name, generation: FIRST_GENERATION, cliOpened: true, cliSessionId: conversationId, cliConfigDir: reportedDir,
      harnessSessionId: conversationId, configDir, cwd, windowId: window.id, seenConversations: [conversationKey(conversationId, configDir)],
    };
    const certain = await this.deps.cliCertain(server, written);
    followCli(written, request, (await this.deps.claudeFolder(server)).folder, certain);
    const running = await this.deps.terminal.find(server, window.id, WINDOW_HARNESS.name, [conversationId]);
    if (running) assertMayEnd(written, running, request);
  }

  private writeDown(found: Movable, { projectId, permissionMode }: MoveRequest): Session {
    const { window, server, conversationId, reportedDir, configDir, cwd } = found;
    return addToThread(this.deps.threads, { threadId: null, projectId, forStep: false }, (threadId) => {
      const session = this.deps.sessions.createInCli(
        { taskId: threadId, projectId, serverName: server.name, harness: WINDOW_HARNESS.name, harnessSessionId: conversationId, cwd, configDir, model: window.workerModel, effort: null, permissionMode },
        { windowId: window.id, configDir: reportedDir, title: window.labelSource === 'user' ? window.label : null },
      );
      if (!session) throw taken(this.deps.sessions.findByConversation(server.name, conversationId)!);
      return session;
    });
  }

  private keptRefusal(sessionId: number, err: unknown): SessionError {
    if (err instanceof SessionError) return new SessionError(err.status, err.code, err.message, { ...err.details, sessionId });
    this.deps.warn(`[sessions] conversation ${sessionId}: it could not be taken from its terminal: ${err instanceof Error ? err.message : String(err)}`);
    return new SessionError(502, 'terminal_failed', 'The conversation could not be taken from the terminal (see the hub log)', { sessionId });
  }

  private window(windowId: number, projectId: number): { window: Window; server: ServerConfig } {
    const window = this.deps.windows.findById(windowId);
    if (!window || window.projectId !== projectId) throw new SessionError(404, 'window_not_found', 'No such window in this project');
    if (window.ownerType !== 'project' || window.taskId !== null) throw new SessionError(409, 'task_window', 'A task\'s window stays in the terminal');
    const server = this.deps.server(window.serverName);
    if (!server) throw new SessionError(404, 'server_not_found', 'Server not found');
    if (server.type !== 'local' && server.type !== 'agent') throw new SessionError(409, 'unsupported_server', 'Chat is not available on this kind of server');
    if (server.isolationIntent) throw new SessionError(409, 'isolated_server', 'Chat is not available on an isolated server');
    if (window.sleeping) throw new SessionError(409, 'window_sleeping', 'The window is asleep');
    if (window.workerType !== null && window.workerType !== 'claude') throw new SessionError(409, 'unsupported_window', 'Only a Claude Code window can be moved');
    return { window, server };
  }

  private async inspect(server: ServerConfig, windowId: number): Promise<WindowInspection> {
    let inspection: WindowInspection | null;
    try {
      inspection = await this.deps.terminal.inspect(server, windowId);
    } catch (err) {
      if (err instanceof HubStoppingError) throw err;
      this.deps.warn(`[sessions] window ${windowId} could not be looked into: ${err instanceof Error ? err.message : String(err)}`);
      throw new SessionError(409, 'window_unreadable', 'What runs in the window cannot be told');
    }
    if (!inspection) throw new SessionError(409, 'window_gone', 'The window is not there');
    if (inspection.claudes.length > 1) throw new SessionError(409, 'multiple_claude', 'More than one Claude Code runs in the window');
    if (inspection.otherClaude) throw new SessionError(409, 'terminal_occupied', 'A Claude Code whose conversation cannot be told runs in the window');
    return inspection;
  }

  /** The conversation and its folder, from what a hook said or the command line of what runs: never from a guess. */
  private conversationOf(window: Window, inspection: WindowInspection): { conversationId: string; reportedDir: string; reportedSinceMs: number } {
    const [claude] = inspection.claudes;
    // What runs speaks for itself only. With nothing running, the panes that are left.
    const reports = this.deps.windows.findClaudeReports(window.id)
      .filter((report) => (claude ? saidBy(claude, report) : inspection.panes.includes(report.pane)))
      .sort((a, b) => b.atMs - a.atMs);
    const several = new Set(reports.map((report) => report.sessionId)).size > 1;
    const report = reports[0];
    const conversationId = report?.sessionId ?? claude?.ids[0];
    if (!conversationId || (!claude && several)) throw new SessionError(409, 'conversation_unidentified', 'Which conversation this window has is not known');
    // Typed without an ID, or moved on since (`/clear`, `/resume`): it is not ended from here.
    if (claude && !claude.ids.includes(conversationId)) {
      throw new SessionError(409, 'terminal_occupied', 'The Claude Code in the window does not say on its command line that it has this conversation');
    }
    if (!report) throw new SessionError(409, 'config_dir_unknown', 'Where this conversation is kept is not known');
    return { conversationId, reportedDir: report.configDir, reportedSinceMs: report.claude?.firstAtMs ?? report.atMs };
  }

  /** Another window that names this conversation and has a `claude` running would be its second writer. */
  private async assertNotElsewhere(server: ServerConfig, windowId: number, conversationId: string): Promise<void> {
    const elsewhere = this.deps.windows.findByServer(server.name).filter((other) => other.id !== windowId && !other.sleeping && (
      other.agentSessionId === conversationId
      || other.claudePaneSessions?.some((pane) => pane.sessionId === conversationId)
      || this.deps.windows.findClaudeReports(other.id).some((report) => report.sessionId === conversationId)
    ));
    for (const other of elsewhere) {
      const details = { window: other.label ? `${formatWindowId(other.id)} ${other.label}` : formatWindowId(other.id) };
      let inspection: WindowInspection | null;
      try {
        inspection = await this.deps.terminal.inspect(server, other.id);
      } catch (err) {
        if (err instanceof HubStoppingError) throw err;
        this.deps.warn(`[sessions] window ${other.id} could not be looked into: ${err instanceof Error ? err.message : String(err)}`);
        throw new SessionError(409, 'other_window_unreadable', 'Whether another window has this conversation open cannot be told', details);
      }
      if (inspection && (inspection.claudes.length > 0 || inspection.otherClaude)) {
        throw new SessionError(409, 'open_in_another_window', 'Another window may have this conversation open', details);
      }
    }
  }

  private async check(windowId: number, projectId: number): Promise<Movable> {
    const { window, server } = this.window(windowId, projectId);
    const open = this.deps.sessions.isCliWindow(windowId);
    await this.deps.assertServerReady(server, WINDOW_HARNESS);
    const inspection = await this.inspect(server, windowId);
    const { conversationId, reportedDir, reportedSinceMs } = this.conversationOf(window, inspection);
    const existing = this.deps.sessions.findByConversation(server.name, conversationId);
    if (existing) throw taken(existing);
    if (open) throw new SessionError(409, 'conversation_taken', 'This window has a chat\'s conversation already');
    await this.assertNotElsewhere(server, windowId, conversationId);
    const base = server.type === 'local' ? this.deps.localConfigDir : null;
    const configDir = asRecorded({ configDir: base }, reportedDir, (await this.deps.claudeFolder(server)).folder);
    // An agent reads the state of a conversation in its own folder only.
    if (server.type === 'agent' && configDir !== null) throw new SessionError(409, 'config_dir_unsupported', 'A conversation kept in another folder on this server cannot be moved');
    const source = this.deps.transcriptSourceProvider.forServer(server, configDir)?.find((each) => each.agentType === 'claude');
    if (!source) throw new SessionError(409, 'unsupported_server', 'The conversations of this server cannot be read');
    const written = await this.deps.conversationExists(server, { harness: WINDOW_HARNESS.name, configDir, harnessSessionId: conversationId });
    const recorded = written ? (await source.getSessionCwd(conversationId))?.cwd : null;
    if (!recorded) throw new SessionError(409, 'conversation_missing', 'The record of the conversation was not found');
    const location = await this.deps.locations.resolve(projectId, server.name, recorded);
    assertTrusted(this.deps.sessions, projectId, server.name, location.root);
    const [claude] = inspection.claudes;
    const draft = claude ? await this.assertIdle(claude, reportedSinceMs, source, server, conversationId, windowId) : null;
    const lastMessage = await lastMessageOf(source, conversationId);
    return { window, server, conversationId, reportedDir, configDir, cwd: location.cwd, draft, lastMessage };
  }

  private async assertIdle(claude: InspectedClaude, reportedSinceMs: number, source: TranscriptSource, server: ServerConfig, conversationId: string, windowId: number): Promise<VisibleInput | null> {
    // The earlier of the two: a start reckoned too late would leave out what was started right after it.
    const since = Math.min(startOf(claude), reportedSinceMs) - START_SLACK_MS;
    return assertCliIdle({
      claude,
      tail: await source.getSessionTailState(conversationId),
      hasPendingQuestion: this.deps.hasPendingQuestion(windowId),
      background: await this.background(source, server, conversationId, since),
    });
  }

  private async background(source: TranscriptSource, server: ServerConfig, conversationId: string, since: number): Promise<BackgroundTasks> {
    let tasks: BackgroundTasks | null | undefined;
    try {
      tasks = await source.runningBackground?.(conversationId, since);
    } catch (err) {
      // Not "nothing runs": an agent that cannot tell would have the work cut off.
      if (err instanceof TranscriptAgentOutdatedError) throw new SessionError(409, 'agent_outdated', `The agent on ${server.name} is too old to move a conversation: update it`);
      throw err;
    }
    if (!tasks) throw new SessionError(409, 'record_unreadable', 'The record of the conversation cannot be read');
    return tasks;
  }
}
