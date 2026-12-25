import { SessionError, type Session } from './Session';
import type { SessionDelivery } from './SessionDelivery';
import { assertNoProblem, type SessionRunners } from './SessionRunners';
import type { SessionRequests } from './requests/SessionRequests';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SqliteTurnRepository } from './SqliteTurnRepository';
import type { ISessionTerminal, TerminalWindow } from './terminal/ISessionTerminal';
import type { ServerConfig } from '../servers/Server';

export interface SessionHandoffDeps {
  sessions: SqliteSessionRepository;
  turns: SqliteTurnRepository;
  requests: SessionRequests;
  runners: SessionRunners;
  delivery: SessionDelivery;
  terminal: ISessionTerminal;
  server(name: string): ServerConfig | null;
  conversationExists(server: ServerConfig, session: Session): Promise<boolean>;
  changed(sessionId: number): void;
  warn(message: string): void;
}

export interface BackToChat {
  /** End what is running in the terminal window. */
  end: boolean;
  /** Which conversation to go on with, when the terminal moved to another one. */
  conversation: 'terminal' | 'chat' | null;
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Hands a conversation between the chat and a terminal, so that only one of them can write to it. Each step leaves a state
 * both directions can start from, wherever the hub or a command fails: the chat's process is ended and seen to be gone
 * before the conversation is the terminal's, and the terminal's before it is the chat's again. Who is still there is told
 * by the same rules as before any start (`IRunnerHost.whatRuns`): `claude` carries the conversation's ID.
 */
export class SessionHandoff {
  constructor(private readonly deps: SessionHandoffDeps) {}

  /** Opens the conversation in a terminal window; the one it already has is answered when it is still there. */
  toTerminal(sessionId: number): Promise<{ windowId: number }> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      this.deps.runners.assertNotBlocked();
      const session = this.require(sessionId);
      const server = this.serverOf(session);
      if (session.owner === 'cli') {
        const open = session.windowId === null ? null : await this.deps.terminal.find(server, session.windowId);
        if (open) return { windowId: open.windowId };
      } else {
        await this.deps.delivery.catchUp(session);
        this.assertNothingLeft(this.require(sessionId));
      }
      await this.deps.runners.assertMayRun(this.require(sessionId));
      await this.deps.runners.retire(sessionId);
      await this.deps.runners.assertNoOtherProcess(sessionId);
      // What the runner wrote on its way out.
      await this.deps.runners.drainFile(this.require(sessionId));
      return this.open(sessionId, server);
    });
  }

  /** Takes the conversation back into the chat. */
  toChat(sessionId: number, back: BackToChat): Promise<void> {
    return this.deps.delivery.exclusive(sessionId, async () => {
      const session = this.require(sessionId);
      if (session.owner === 'chat') return;
      const server = this.serverOf(session);
      const next = this.conversationToFollow(session, back.conversation);
      const window = session.windowId === null ? null : await this.deps.terminal.find(server, session.windowId);
      if (window) await this.close(server, window, back.end);
      // Another terminal may have it open, or a window that is gone may have left `claude` behind.
      await this.deps.runners.assertNoOtherProcess(sessionId);
      if (next !== null && !this.deps.sessions.changeConversation(sessionId, session.harnessSessionId, next)) {
        throw new SessionError(409, 'conversation_taken', 'The conversation the terminal is in belongs to another chat: go back to this chat\'s own');
      }
      this.deps.sessions.setOwner(sessionId, 'chat');
      this.deps.changed(sessionId);
    });
  }

  private async open(sessionId: number, server: ServerConfig): Promise<{ windowId: number }> {
    const resume = await this.deps.conversationExists(server, this.require(sessionId));
    // The gate may have closed while the runner ended.
    this.deps.runners.assertNotBlocked();
    this.deps.sessions.setOwner(sessionId, 'cli');
    let windowId: number | null = null;
    try {
      await this.deps.terminal.open(this.require(sessionId), server, resume, (id) => {
        windowId = id;
        this.deps.sessions.setWindow(sessionId, id);
      });
    } catch (err) {
      // No window is left: the chat has it again.
      this.deps.sessions.setOwner(sessionId, 'chat');
      this.deps.changed(sessionId);
      this.deps.warn(`[sessions] conversation ${sessionId}: it could not be opened in a terminal: ${reasonOf(err)}`);
      throw new SessionError(502, 'terminal_failed', 'The terminal could not be opened (see the hub log)');
    }
    this.deps.changed(sessionId);
    return { windowId: windowId! };
  }

  private async close(server: ServerConfig, window: TerminalWindow, end: boolean): Promise<void> {
    if (window.occupied && !end) {
      throw new SessionError(409, 'terminal_running', 'Something is still running in the terminal window: end it, or go back with `end`', { windowId: window.windowId });
    }
    await this.deps.terminal.close(server, window.windowId);
  }

  /** The ID to take over when the terminal is in another conversation than the chat left (`/clear`, a resume). */
  private conversationToFollow(session: Session, choice: BackToChat['conversation']): string | null {
    const theirs = session.cliSessionId;
    if (theirs === null || theirs === session.harnessSessionId) return null;
    if (choice === null) {
      throw new SessionError(409, 'conversation_changed', 'The terminal is in another conversation now (after /clear or a resume): choose which one the chat goes on with', { harnessSessionId: theirs });
    }
    return choice === 'terminal' ? theirs : null;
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
