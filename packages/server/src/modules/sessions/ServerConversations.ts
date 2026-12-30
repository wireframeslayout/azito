// The conversations that have a runner on one agent server, for whoever is about to remove that server or close it off.
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { ServerConfig } from '../servers/Server';
import { hasTerminal } from './harness/conversationHarnesses';
import type { IRunnerHost } from './host/IRunnerHost';
import { SessionError } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import type { SessionRequests } from './requests/SessionRequests';
import type { SqliteTurnRepository } from './SqliteTurnRepository';
import type { UnseenHandback } from './unseenHandback';

const STOP_WAIT_MS = 20_000;
const POLL_MS = 100;
const BUSY = 'is busy just now';
const BUSY_ATTEMPTS = 20;
const BUSY_WAIT_MS = 250;

type ServerRunners = Pick<IRunnerHost, 'whatRuns' | 'isRunning' | 'probe' | 'stop' | 'remove'>;

export interface ServerConversationsDeps {
  sessions: Pick<SqliteSessionRepository, 'list' | 'find'>;
  /** The runner host of an agent server, whatever conversations the hub has on record. */
  hostOf(server: ServerConfig): ServerRunners;
  /** The conversations the server holds files of (`storedOn`). */
  storedOn(server: ServerConfig): Promise<number[]>;
  log(line: string): void;
  /** The server holds nothing of this hub's any more. */
  released(serverName: string): void;
  turns: Pick<SqliteTurnRepository, 'unfinished'>;
  requests: Pick<SessionRequests, 'hasWaiting'>;
  unseen: Pick<UnseenHandback, 'assertNothingLeft' | 'handBack'>;
  /** Runs `work` if nothing else is at the conversation; false otherwise. */
  ifFree(sessionId: number, work: () => Promise<boolean>): Promise<boolean>;
}

export class ServerConversations {
  constructor(private readonly deps: ServerConversationsDeps) {}

  /** How many conversations have a process on the server. Rejects when that cannot be told. */
  async running(server: ServerConfig): Promise<number> {
    const host = this.deps.hostOf(server);
    let count = 0;
    for (const id of await this.ids(server)) if (await this.ifSupported(() => host.isRunning(id), false)) count += 1;
    return count;
  }

  /**
   * Before the server is removed (the caller holds the server's lock, so nothing new starts there): one line for each
   * conversation that still has work, and then nothing is changed. Otherwise the idle runners are ended and their files
   * removed, with every one of the conversations held from the first look to the last removal. A server that cannot be
   * reached is judged by what the hub has on record: a runner left there ends by itself once no hub comes.
   */
  async release(server: ServerConfig, { mustReach = false } = {}): Promise<string[]> {
    let ids: number[];
    try {
      ids = await this.ids(server);
    } catch (err) {
      if (mustReach || !(err instanceof AgentUnreachableError)) throw err;
      ids = this.recorded(server);
    }
    const release = async (): Promise<string[]> => {
      const working = await this.releaseHeld(server, ids, mustReach);
      if (working.length === 0) this.deps.released(server.name);
      return working;
    };
    // A look at a conversation that is under way (the hub picking it up again) is let to finish.
    let working = await this.holding(ids, release);
    for (let attempt = 1; attempt < BUSY_ATTEMPTS && working.some((line) => line.endsWith(BUSY)); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT_MS));
      working = await this.holding(ids, release);
    }
    return working;
  }

  private async holding(ids: number[], work: () => Promise<string[]>): Promise<string[]> {
    const [first, ...rest] = ids;
    if (first === undefined) return work();
    let result: string[] = [];
    const free = await this.deps.ifFree(first, async () => {
      result = await this.holding(rest, work);
      return true;
    });
    return free ? result : [`conversation ${first} ${BUSY}`];
  }

  private async releaseHeld(server: ServerConfig, ids: number[], mustReach: boolean): Promise<string[]> {
    if (ids.length === 0) return [];
    const host = this.deps.hostOf(server);
    const working: string[] = [];
    for (const id of ids) {
      const line = await this.work(server, host, id, mustReach);
      if (line) working.push(line);
    }
    if (working.length > 0) return working;
    let scheduled = 0;
    for (const id of ids) {
      try {
        if (await this.hasSchedules(host, id)) scheduled += 1;
        await this.ifSupported(() => this.end(host, id), undefined);
      } catch (err) {
        if (mustReach && err instanceof AgentUnreachableError) throw err;
        if (!(err instanceof AgentUnreachableError)) return [`conversation ${id}: ${(err as Error).message}`];
      }
    }
    if (scheduled > 0) this.deps.log(`[sessions] ${server.name}: ${scheduled} conversation(s) with scheduled tasks were ended.`);
    // Last, when nothing can stop the removal any more: what a CLI had and nothing is left of is the chat's again.
    for (const id of ids) if (this.unseenCli(id)) this.deps.unseen.handBack(id);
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
      for (const id of await this.deps.storedOn(server)) {
        const session = this.deps.sessions.find(id);
        if (session && !session.archivedAt && session.serverName === server.name) continue;
        await this.end(host, id);
      }
    } catch (err) {
      if (err instanceof SessionError && err.code === 'agent_outdated') return;
      warn(`[sessions] ${server.name}: files of conversations that are gone are kept for now: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Those the hub has on record as having had a runner there, and those the server holds files of: a conversation that was
   * removed with its project may still have its runner.
   */
  private async ids(server: ServerConfig): Promise<number[]> {
    if (server.type !== 'agent') return [];
    const stored = await this.deps.storedOn(server);
    return [...new Set([...this.recorded(server), ...stored])];
  }

  private recorded(server: ServerConfig): number[] {
    if (server.type !== 'agent') return [];
    return this.deps.sessions.list({ archived: false })
      .filter((s) => s.serverName === server.name && (s.runnerInstance > 0 || s.owner === 'cli')).map((s) => s.id);
  }

  /** A conversation a CLI has whose harness this version has no CLI for: the person cannot end that CLI from here. */
  private unseenCli(id: number): boolean {
    const session = this.deps.sessions.find(id);
    return session?.owner === 'cli' && !hasTerminal(session.harness);
  }

  private async work(server: ServerConfig, host: ServerRunners, id: number, mustReach: boolean): Promise<string | null> {
    const session = this.deps.sessions.find(id);
    if (session?.owner === 'cli') {
      const open = `conversation ${id} is open in a CLI window: go back to the chat first`;
      if (hasTerminal(session.harness)) return open;
      try {
        await this.deps.unseen.assertNothingLeft(session, server);
      } catch (err) {
        if (!(err instanceof SessionError) && !(err instanceof AgentUnreachableError)) throw err;
        return `${open} (${err.message})`;
      }
    }
    if (this.deps.turns.unfinished(id).length > 0) return `conversation ${id} has a message that has not ended`;
    if (this.deps.requests.hasWaiting(id)) return `conversation ${id} is waiting for an answer`;
    try {
      return await this.ifSupported(async () => {
        const running = await host.whatRuns(id);
        if (!running) return null;
        const state = await host.probe(id);
        if (!state) return `conversation ${id}: ${running.reason}`;
        return state.busy ? `conversation ${id} is working` : null;
      }, null);
    } catch (err) {
      if (!mustReach && err instanceof AgentUnreachableError) return null;
      throw err;
    }
  }

  private async hasSchedules(host: ServerRunners, id: number): Promise<boolean> {
    // An older runner says nothing of them.
    const work = (await this.ifSupported(() => host.probe(id), null))?.work;
    return !!work && (!!work.schedules?.length || !!work.schedulesUnknown);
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
