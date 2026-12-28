// Takes the conversation a terminal window has into a chat. Everything is checked before anything is touched; then it is
// written down as a conversation open in the CLI and taken back the way any is (`SessionHandoff.toChat`), so that a hub
// that stops in between leaves a conversation the user can go on with.
import type { KeyedMutex } from '../../shared/keyedMutex';
import type { ServerConfig } from '../servers/Server';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import type { VisibleInput } from '../transcripts/chatInputGuard';
import type { IWindowRepository, Window } from '../windows/Window';
import type { ClaudeFolderOf } from './claudeFolder';
import { SessionError, type PermissionMode, type Session } from './Session';
import type { BackToChat, SessionHandoff } from './SessionHandoff';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import { asRecorded } from './startMode';
import { assertTrusted, type StartLocationPolicy } from './StartLocationPolicy';
import { HubStoppingError } from './stopGate';
import { assertCliIdle, unfinishedBackground } from './terminal/cliBusy';
import type { ISessionTerminal, WindowInspection } from './terminal/ISessionTerminal';

export interface AdoptWindowDeps {
  sessions: SqliteSessionRepository;
  windows: Pick<IWindowRepository, 'findById' | 'findClaudeReport'>;
  server(name: string): ServerConfig | null;
  terminal: Pick<ISessionTerminal, 'inspect'>;
  locations: Pick<StartLocationPolicy, 'resolve'>;
  conversationExists(server: ServerConfig, conversation: Pick<Session, 'configDir' | 'harnessSessionId'>): Promise<boolean>;
  transcriptSourceProvider: TranscriptSourceProvider;
  claudeFolder: ClaudeFolderOf;
  /** The hub's own configuration folder setting, which a new chat on this machine is written down with. */
  localConfigDir: string | null;
  handoff: Pick<SessionHandoff, 'toChat'>;
  assertNotBlocked(): void;
  assertServerReady(server: ServerConfig): Promise<void>;
  /** A question the hub knows to be waiting in the window. */
  hasPendingQuestion(windowId: number): boolean;
  mutex: KeyedMutex;
  changed(sessionId: number): void;
  warn(message: string): void;
}

export interface MoveRequest extends Omit<BackToChat, 'ending'> {
  projectId: number;
  permissionMode: PermissionMode;
}

export interface MovePreview {
  /** Why it cannot be moved now; null when it can be tried. */
  refusal: ({ code: string; error: string } & Record<string, unknown>) | null;
  draft: VisibleInput | null;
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
}

const taken = (session: Session): SessionError => (
  new SessionError(409, 'conversation_taken', 'This conversation is a chat already', { sessionId: session.id, archived: session.archivedAt !== null })
);

export class AdoptWindow {
  constructor(private readonly deps: AdoptWindowDeps) {}

  /** Whether pressing "chat" on this window moves it (a Claude Code window), or only changes what is shown. */
  movable(window: Window): boolean {
    const server = this.deps.server(window.serverName);
    if (!server || (server.type !== 'local' && server.type !== 'agent') || server.isolationIntent) return false;
    if (window.ownerType !== 'project' || window.taskId !== null || this.deps.sessions.isCliWindow(window.id)) return false;
    return window.workerType === 'claude' || (window.workerType === null && this.deps.windows.findClaudeReport(window.id) !== null);
  }

  /** Looks only: nothing is ended or written. */
  async preview(windowId: number, projectId: number): Promise<MovePreview> {
    try {
      return { refusal: null, draft: (await this.check(windowId, projectId)).draft };
    } catch (err) {
      if (!(err instanceof SessionError)) throw err;
      return { refusal: { code: err.code, error: err.message, ...err.details }, draft: null };
    }
  }

  /** The conversation's ID in the chat. A refusal after something was ended carries `sessionId`: the row stays. */
  move(windowId: number, request: MoveRequest): Promise<number> {
    return this.deps.mutex.withLock(`adopt:${windowId}`, async () => {
      this.deps.assertNotBlocked();
      const session = this.writeDown(await this.check(windowId, request.projectId), request);
      this.deps.changed(session.id);
      let ended = false;
      const { end, endSeen, conversation, seen } = request;
      try {
        await this.deps.handoff.toChat(session.id, { end, endSeen, conversation, seen, ending: () => { ended = true; } });
      } catch (err) {
        // A stopping hub writes nothing: the next one finds it as a conversation the CLI has.
        if (err instanceof HubStoppingError) throw err;
        if (!ended) this.deps.sessions.remove(session.id);
        this.deps.changed(session.id);
        if (!ended) throw err;
        throw this.keptRefusal(session.id, err);
      }
      return session.id;
    });
  }

  private writeDown(found: Movable, { projectId, permissionMode }: MoveRequest): Session {
    const { window, server, conversationId, reportedDir, configDir, cwd } = found;
    const session = this.deps.sessions.createInCli(
      { taskId: null, projectId, serverName: server.name, harnessSessionId: conversationId, cwd, configDir, model: window.workerModel, effort: null, permissionMode },
      { windowId: window.id, configDir: reportedDir, title: window.labelSource === 'user' ? window.label : null },
    );
    if (!session) throw taken(this.deps.sessions.findByConversation(server.name, conversationId)!);
    return session;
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
  private conversationOf(window: Window, inspection: WindowInspection): { conversationId: string; reportedDir: string } {
    const report = this.deps.windows.findClaudeReport(window.id);
    const [claude] = inspection.claudes;
    const conversationId = report?.sessionId ?? claude?.ids[0];
    if (!conversationId) throw new SessionError(409, 'conversation_unidentified', 'Which conversation this window has is not known');
    // Typed without an ID, or moved on since (`/clear`, `/resume`): it is not ended from here.
    if (claude && !claude.ids.includes(conversationId)) {
      throw new SessionError(409, 'terminal_occupied', 'The Claude Code in the window does not say on its command line that it has this conversation');
    }
    if (report?.sessionId !== conversationId) throw new SessionError(409, 'config_dir_unknown', 'Where this conversation is kept is not known');
    return { conversationId, reportedDir: report.configDir };
  }

  private async check(windowId: number, projectId: number): Promise<Movable> {
    const { window, server } = this.window(windowId, projectId);
    const open = this.deps.sessions.isCliWindow(windowId);
    await this.deps.assertServerReady(server);
    const inspection = await this.inspect(server, windowId);
    const { conversationId, reportedDir } = this.conversationOf(window, inspection);
    const existing = this.deps.sessions.findByConversation(server.name, conversationId);
    if (existing) throw taken(existing);
    if (open) throw new SessionError(409, 'conversation_taken', 'This window has a chat\'s conversation already');
    const base = server.type === 'local' ? this.deps.localConfigDir : null;
    const configDir = asRecorded({ configDir: base }, reportedDir, (await this.deps.claudeFolder(server)).folder);
    // An agent reads the state of a conversation in its own folder only.
    if (server.type === 'agent' && configDir !== null) throw new SessionError(409, 'config_dir_unsupported', 'A conversation kept in another folder on this server cannot be moved');
    const source = this.deps.transcriptSourceProvider.forServer(server, configDir)?.find((each) => each.agentType === 'claude');
    if (!source) throw new SessionError(409, 'unsupported_server', 'The conversations of this server cannot be read');
    const written = await this.deps.conversationExists(server, { configDir, harnessSessionId: conversationId });
    const recorded = written ? (await source.getSessionCwd(conversationId))?.cwd : null;
    if (!recorded) throw new SessionError(409, 'conversation_missing', 'The record of the conversation was not found');
    const location = await this.deps.locations.resolve(projectId, server.name, recorded);
    assertTrusted(this.deps.sessions, projectId, server.name, location.root);
    const [claude] = inspection.claudes;
    const draft = claude ? assertCliIdle({
      claude,
      tail: await source.getSessionTailState(conversationId),
      hasPendingQuestion: this.deps.hasPendingQuestion(windowId),
      background: await this.background(source, conversationId, claude.startMs),
    }) : null;
    return { window, server, conversationId, reportedDir, configDir, cwd: location.cwd, draft };
  }

  private background(source: Parameters<typeof unfinishedBackground>[0], conversationId: string, startMs: number | null): Promise<string[]> {
    if (startMs === null) throw new SessionError(409, 'window_unreadable', 'When the Claude Code in the window started cannot be told');
    return unfinishedBackground(source, conversationId, startMs);
  }
}
