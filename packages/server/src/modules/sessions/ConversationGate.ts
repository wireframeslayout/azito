import type { KeyedMutex } from '../../shared/keyedMutex';
import { ConversationHeldError, type HeldConversation, type IConversationGate, type ResumeTarget } from '../agents/ConversationGate';
import type { ClaudeFolder } from './claudeFolder';
import { SessionError, type Session } from './Session';
import { asRecorded, resumesConversation } from './startMode';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import { buildCliLaunch } from './terminal/cliLaunch';

export interface ConversationGateDeps {
  sessions: SqliteSessionRepository;
  /** The same mutex the conversations are sent to and handed over under. */
  mutex: KeyedMutex;
  claudeCommand: string[];
  /** The server's folder, by name (rejects for a server that is gone). */
  claudeFolder(serverName: string): Promise<ClaudeFolder>;
  conversationExists(session: Session): Promise<boolean>;
}

interface Named {
  session: Session;
  ids: string[];
  /** The ID that was found in the target. */
  found: string;
}

/** The conversation the CLI is in: its own when it said so, with the folder it said. A folder it did not say is not assumed. */
function cliConversation(session: Session, defaultConfigDir: string): Session {
  if (session.cliSessionId === null) return session;
  if (session.cliConfigDir === null) {
    throw new SessionError(409, 'conversation_unknown', 'Where the CLI\'s conversation is kept is not known, so its window is not started again: go back to the chat first');
  }
  return { ...session, harnessSessionId: session.cliSessionId, configDir: asRecorded(session, session.cliConfigDir, defaultConfigDir) };
}

export class ConversationGate implements IConversationGate {
  constructor(private readonly deps: ConversationGateDeps) {}

  assert(target: ResumeTarget): void {
    for (const named of this.named(target)) this.assertHolder(named, target.windowId);
  }

  async launching<T>(target: ResumeTarget, run: (held: HeldConversation | null) => Promise<T>): Promise<T> {
    const keys = this.named(target).map((named) => named.session.id).sort((a, b) => a - b);
    const locked = (rest: number[]): Promise<T> => {
      if (rest.length > 0) return this.deps.mutex.withLock(`session:${rest[0]}`, () => locked(rest.slice(1)));
      // Looked at again now that nothing can change hands.
      this.assert(target);
      const [own] = this.named(target);
      return run(own ? this.held(own) : null);
    };
    return locked(keys);
  }

  private assertHolder({ session, found }: Named, windowId: number | null): void {
    if (session.owner === 'cli' && windowId !== null && session.windowId === windowId) return;
    throw new ConversationHeldError(found, session.owner === 'cli' ? 'cli' : 'chat');
  }

  private named({ ids = [], command }: ResumeTarget): Named[] {
    const wanted = new Set(ids.filter((id): id is string => typeof id === 'string').map((id) => id.toLowerCase()));
    const text = command?.toLowerCase() ?? '';
    return this.deps.sessions.held().flatMap(({ session, ids: held }) => {
      const found = held.find((id) => wanted.has(id.toLowerCase()) || text.includes(id.toLowerCase()));
      return found === undefined ? [] : [{ session, ids: held, found }];
    });
  }

  private held({ session, ids }: Named): HeldConversation {
    return {
      ids,
      launch: async () => {
        const found = this.deps.sessions.find(session.id)!;
        const { folder, named } = await this.deps.claudeFolder(found.serverName);
        const current = cliConversation(found, folder);
        const resume = resumesConversation(current, await this.deps.conversationExists(current));
        if (resume) this.deps.sessions.markSeen(current.id, current);
        return buildCliLaunch(current, resume, this.deps.claudeCommand, named);
      },
    };
  }
}
