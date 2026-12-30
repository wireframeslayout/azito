// A conversation a CLI has, of a harness this version has no CLI for (the hub was put back to an earlier version): the CLI
// cannot be asked, ended or read. It is the chat's again only once nothing of it is seen to be left.
import type { ServerConfig } from '../servers/Server';
import type { ConversationTools } from './ConversationTools';
import { hasTerminal } from './harness/conversationHarnesses';
import { SessionError, type Session } from './Session';
import type { SessionRunners } from './SessionRunners';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import { HubStoppingError } from './stopGate';
import type { ISessionTerminal } from './terminal/ISessionTerminal';

export interface UnseenHandbackDeps {
  sessions: Pick<SqliteSessionRepository, 'find' | 'keepConversation' | 'setSchedulesUnknown' | 'setOwner'>;
  runners: Pick<SessionRunners, 'assertNoOtherProcess'>;
  terminal: Pick<ISessionTerminal, 'mayStillBeOpen'>;
  tools: Pick<ConversationTools, 'handedBack'>;
  changed(sessionId: number): void;
  warn(message: string): void;
}

/**
 * The IDs a process that has the conversation may carry. Where its CLI cannot be taken over, the one that CLI moved to
 * is one too: otherwise the chat's own are all that is known to be the conversation's.
 */
export function idsToLookFor(sessions: Pick<SqliteSessionRepository, 'identity' | 'conversationIds'>, sessionId: number): string[] {
  const ids = sessions.conversationIds(sessionId);
  const session = sessions.identity(sessionId);
  return session?.cliSessionId && !hasTerminal(session.harness) ? [...ids, session.cliSessionId] : ids;
}

export class UnseenHandback {
  constructor(private readonly deps: UnseenHandbackDeps) {}

  /** Rejects with why the conversation cannot be taken back now. Changes nothing. */
  async assertNothingLeft(session: Session, server: ServerConfig): Promise<void> {
    // A window that cannot be looked for counts as there.
    const open = await this.deps.terminal.mayStillBeOpen(server, session.windowId, session.cliWindow).catch((err: unknown) => {
      if (err instanceof HubStoppingError) throw err;
      this.deps.warn(`[sessions] conversation ${session.id}: whether its CLI window is there cannot be told: ${err instanceof Error ? err.message : String(err)}`);
      return true;
    });
    if (open) {
      throw new SessionError(409, 'cli_window_open', 'Its CLI window is there, or cannot be looked for: close it, then go back to the chat',
        session.windowId === null ? {} : { windowId: session.windowId });
    }
    await this.deps.runners.assertNoOtherProcess(session.id);
  }

  /**
   * After `assertNothingLeft`. Its record is not read, so what the CLI scheduled is not known, and a conversation the CLI
   * had moved to is not gone on with: it is kept with the earlier ones.
   */
  handBack(sessionId: number): void {
    const { cliSessionId, cliConfigDir } = this.deps.sessions.find(sessionId)!;
    // Before the owner changes, which forgets what the CLI was in.
    if (cliSessionId !== null) this.deps.sessions.keepConversation(sessionId, cliSessionId, cliConfigDir);
    this.deps.sessions.setSchedulesUnknown(sessionId, true);
    this.deps.sessions.setOwner(sessionId, 'chat', null);
    this.deps.tools.handedBack(sessionId);
    this.deps.changed(sessionId);
  }
}
