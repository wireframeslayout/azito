import type { KeyedMutex } from '../../shared/keyedMutex';
import { ConversationHeldError, type HeldConversation, type IConversationGate, type ResumeTarget } from '../agents/ConversationGate';
import type { ClaudeFolder } from './claudeFolder';
import type { HarnessTerminal } from './harness/ConversationHarness';
import { terminalOf } from './harness/conversationHarnesses';
import { SessionError, type Session } from './Session';
import { asRecorded, resumesConversation } from './startMode';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { CliLaunchTarget } from './terminal/cliLaunch';
import type { CliToolsFor } from './terminal/cliTools';

export interface ConversationGateDeps {
  sessions: SqliteSessionRepository;
  /** The same mutex the conversations are sent to and handed over under. */
  mutex: KeyedMutex;
  claudeCommand: string[];
  /** The harness's folder on the server of that name (rejects for a server that is gone). */
  folder(terminal: HarnessTerminal, serverName: string): Promise<ClaudeFolder>;
  /** The host and owner a CLI window is started on, by server name. */
  terminalTarget(serverName: string): CliLaunchTarget;
  /** A new key for the window's CLI: a window made again is given one again. */
  cliTools: CliToolsFor;
  conversationExists(session: Session): Promise<boolean>;
  /** The CLI window of a conversation is about to be made again, or has just been. */
  windowRemade(windowId: number): void;
  /** Whether what is recorded of the CLI's conversation may be gone on with. */
  certain(session: Session): Promise<boolean>;
  /** Whether a `claude` of the conversation is a process (`IRunnerHost.isRunning`: rejects when it cannot be told). */
  isRunning(sessionId: number): Promise<boolean>;
}

interface Named {
  session: Session;
  ids: string[];
  /** The ID that was found in the target. */
  found: string;
}

/** The conversation the CLI is in: its own when it said so, with the folder it said. A folder it did not say is not assumed. */
function cliConversation(session: Session, defaultConfigDir: string, certain: boolean): Session {
  if (session.cliSessionId === null) return session;
  if (session.cliConfigDir === null || !certain) {
    throw new SessionError(409, 'conversation_unknown', 'Where the CLI\'s conversation is kept is not known, so its window is not started again: go back to the chat first');
  }
  return { ...session, harnessSessionId: session.cliSessionId, configDir: asRecorded(session, session.cliConfigDir, defaultConfigDir) };
}

export class ConversationGate implements IConversationGate {
  constructor(private readonly deps: ConversationGateDeps) {}

  assert(target: ResumeTarget): void {
    for (const named of this.named(target)) this.assertHolder(named, target.windowId);
  }

  exclusiveForWindow<T>(windowId: number, run: () => Promise<T>): Promise<T> {
    const own = this.deps.sessions.held().find(({ session }) => session.owner === 'cli' && session.windowId === windowId);
    return own ? this.deps.mutex.withLock(`session:${own.session.id}`, run) : run();
  }

  windowStopped(windowId: number): void {
    for (const { session } of this.deps.sessions.held()) {
      if (session.owner === 'cli' && session.windowId === windowId) this.deps.sessions.setWindowState(session.id, 'cli_window_gone');
    }
  }

  async launching<T>(target: ResumeTarget, run: (held: HeldConversation | null) => Promise<T>): Promise<T> {
    const keys = this.named(target).map((named) => named.session.id).sort((a, b) => a - b);
    const locked = (rest: number[]): Promise<T> => {
      if (rest.length > 0) return this.deps.mutex.withLock(`session:${rest[0]}`, () => locked(rest.slice(1)));
      // Looked at again now that nothing can change hands.
      this.assert(target);
      const [own] = this.named(target);
      // Before anything of the window is touched: what a launch here starts is the harness's CLI.
      if (own) terminalOf(own.session.harness);
      if (!own || target.windowId === null) return run(own ? this.held(own) : null);
      return this.remaking(target.windowId, () => run(this.held(own)));
    };
    return locked(keys);
  }

  private async remaking<T>(windowId: number, run: () => Promise<T>): Promise<T> {
    this.deps.windowRemade(windowId);
    try {
      return await run();
    } finally {
      this.deps.windowRemade(windowId);
    }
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
      forStep: session.forStep,
      assertNotRunning: async () => {
        if (!(await this.deps.isRunning(session.id))) return;
        throw new SessionError(409, 'cli_running', 'This conversation\'s claude is still running in the window: end it there first');
      },
      launch: async () => {
        const certain = await this.deps.certain(this.deps.sessions.find(session.id)!);
        const found = this.deps.sessions.find(session.id)!;
        const terminal = terminalOf(found.harness);
        const folder = await this.deps.folder(terminal, found.serverName);
        const current = cliConversation(found, folder.folder, certain);
        const resume = resumesConversation(current, await this.deps.conversationExists(current));
        if (resume) this.deps.sessions.markSeen(current.id, current);
        // The key is for the window about to run it, whatever was last seen.
        this.deps.sessions.setWindowState(current.id, null);
        return terminal.launch(current, resume, this.deps.claudeCommand, await this.deps.cliTools(current), folder, this.deps.terminalTarget(found.serverName));
      },
    };
  }
}
