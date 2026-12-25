// The conversations that have a runner on one agent server, for whoever is about to remove that server or close it off.
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { ServerConfig } from '../servers/Server';
import type { IRunnerHost } from './host/IRunnerHost';
import { SessionError, type Session } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SessionRequests } from './requests/SessionRequests';
import type { SqliteTurnRepository } from './SqliteTurnRepository';

const STOP_WAIT_MS = 20_000;
const POLL_MS = 100;

export interface ServerConversationsDeps {
  sessions: Pick<SqliteSessionRepository, 'list' | 'find'>;
  /** The runner host of an agent server, whatever conversations the hub has on record. */
  hostOf(server: ServerConfig): Pick<IRunnerHost, 'storedSessionIds' | 'isRunning' | 'stop' | 'remove'>;
  turns: Pick<SqliteTurnRepository, 'unfinished'>;
  requests: Pick<SessionRequests, 'hasWaiting'>;
  host: Pick<IRunnerHost, 'whatRuns' | 'isRunning' | 'probe' | 'stop' | 'remove'>;
}

export class ServerConversations {
  constructor(private readonly deps: ServerConversationsDeps) {}

  /** How many conversations have a process on the server. Rejects when that cannot be told. */
  async running(server: ServerConfig): Promise<number> {
    let count = 0;
    for (const session of this.started(server)) if (await this.ifSupported(() => this.deps.host.isRunning(session.id), false)) count += 1;
    return count;
  }

  /**
   * Before the server is removed: one line for each conversation there that still has work, and then nothing is changed.
   * Otherwise the idle runners are ended and their files removed. A server that cannot be reached is judged by what the
   * hub has on record: a runner left there ends by itself once no hub comes.
   */
  async release(server: ServerConfig): Promise<string[]> {
    const found = this.started(server);
    const working: string[] = [];
    for (const session of found) {
      const line = await this.work(session.id);
      if (line) working.push(line);
    }
    if (working.length > 0) return working;
    for (const session of found) {
      try {
        await this.ifSupported(() => this.end(this.deps.host, session.id), undefined);
      } catch (err) {
        if (!(err instanceof AgentUnreachableError)) return [`conversation ${session.id}: ${(err as Error).message}`];
      }
    }
    return [];
  }

  /**
   * Removes what an agent server still holds of conversations the hub no longer has there (a removed project, an archive
   * made while the server was away). One that cannot be checked is left for the next start of the hub.
   */
  async sweep(server: ServerConfig, warn: (line: string) => void): Promise<void> {
    if (server.type !== 'agent') return;
    const host = this.deps.hostOf(server);
    try {
      for (const id of await host.storedSessionIds()) {
        const session = this.deps.sessions.find(id);
        if (session && !session.archivedAt && session.serverName === server.name) continue;
        await this.end(host, id);
      }
    } catch (err) {
      if (err instanceof SessionError && err.code === 'agent_outdated') return;
      warn(`[sessions] ${server.name}: files of conversations that are gone are kept for now: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Those of the server that have ever had a runner. */
  private started(server: ServerConfig): Session[] {
    if (server.type !== 'agent') return [];
    return this.deps.sessions.list({ archived: false }).filter((s) => s.serverName === server.name && s.runnerInstance > 0);
  }

  private async work(id: number): Promise<string | null> {
    if (this.deps.turns.unfinished(id).length > 0) return `conversation ${id} has a message that has not ended`;
    if (this.deps.requests.hasWaiting(id)) return `conversation ${id} is waiting for an answer`;
    try {
      return await this.ifSupported(async () => {
        const running = await this.deps.host.whatRuns(id);
        if (!running) return null;
        const state = await this.deps.host.probe(id);
        if (!state) return `conversation ${id}: ${running.reason}`;
        return state.busy ? `conversation ${id} is working` : null;
      }, null);
    } catch (err) {
      if (err instanceof AgentUnreachableError) return null;
      throw err;
    }
  }

  private async end(host: Pick<IRunnerHost, 'isRunning' | 'stop' | 'remove'>, id: number): Promise<void> {
    await host.stop(id, true);
    const deadline = Date.now() + STOP_WAIT_MS;
    while (await host.isRunning(id)) {
      if (Date.now() > deadline) throw new SessionError(409, 'runner_still_running', 'its process did not end');
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    await host.remove(id);
  }

  /** An agent from before conversations has none. */
  private async ifSupported<T>(ask: () => Promise<T>, none: T): Promise<T> {
    try {
      return await ask();
    } catch (err) {
      if (err instanceof SessionError && err.code === 'agent_outdated') return none;
      throw err;
    }
  }
}
