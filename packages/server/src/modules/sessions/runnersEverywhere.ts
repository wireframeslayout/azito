import type { AgentRecords } from './agentRecords';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { CURRENT_GENERATION } from '../../shared/db/generation/generations';
import { findConversationHarness } from './harness/conversationHarnesses';
import { AgentRunnerHost } from './host/AgentRunnerHost';
import type { IRunnerHost } from './host/IRunnerHost';
import { DEFAULT_RUNNER_TIMING, type RunnerTiming } from './host/LocalRunnerHost';
import type { ConversationRunners } from './runningConversations';
import { SessionError } from './Session';
import type { SqliteSessionRepository } from './SqliteSessionRepository';
import { idsToLookFor } from './unseenHandback';

export interface AgentHostsDeps {
  sessions: Pick<SqliteSessionRepository, 'identity' | 'openIdentities' | 'conversationIds'>;
  serverRepo: Pick<IServerRepository, 'findAll' | 'findByName'>;
  transportFactory: TransportFactory;
  hubId: string;
  records: AgentRecords;
  timing?: RunnerTiming;
}

/** The runner host of an agent server. */
export function agentHostOf(deps: AgentHostsDeps, server: ServerConfig): AgentRunnerHost {
  return new AgentRunnerHost({
    serverName: server.name,
    agent: deps.transportFactory.getAgentTransport(server),
    hubId: deps.hubId,
    dbGeneration: CURRENT_GENERATION,
    timing: deps.timing ?? DEFAULT_RUNNER_TIMING,
    conversationIds: (id) => idsToLookFor(deps.sessions, id),
    harnessOf: (id) => {
      const name = deps.sessions.identity(id)?.harness;
      // One this version does not have is still named: the agent may have it.
      return name === undefined ? null : { name, everyAgentRunsIt: findConversationHarness(name)?.everyAgentRunsIt ?? false };
    },
  });
}

/**
 * The conversations of this hub an agent server holds files of. A server that cannot hold one says none by not knowing the
 * question (an agent from before conversations). One that cannot be reached is
 * taken to hold none only when the hub never started a conversation there; otherwise this rejects.
 */
export async function storedOn(deps: AgentHostsDeps, server: ServerConfig): Promise<number[]> {
  try {
    return await agentHostOf(deps, server).storedSessionIds();
  } catch (err) {
    // (`unsupported_server`: an agent from before conversations on Windows, which holds none.)
    if (err instanceof SessionError && (err.code === 'agent_outdated' || err.code === 'unsupported_server')) return [];
    if (err instanceof AgentUnreachableError && !deps.records.has(server.name)
      && !remoteSessionIds(deps).some((id) => deps.sessions.identity(id)?.serverName === server.name)) return [];
    throw err;
  }
}

/** The agent server a conversation is on; null when it is on the hub's machine (or the hub has no record of it). */
export function agentServerOf(deps: Pick<AgentHostsDeps, 'sessions' | 'serverRepo'>, sessionId: number): ServerConfig | null {
  const session = deps.sessions.identity(sessionId);
  const server = session ? deps.serverRepo.findByName(session.serverName) : null;
  return server?.type === 'agent' ? server : null;
}

/** The conversations on agent servers that may have a runner there, from the hub's records. */
export function remoteSessionIds(deps: Pick<AgentHostsDeps, 'sessions' | 'serverRepo'>): number[] {
  return deps.sessions.openIdentities()
    .filter((s) => s.runnerInstance > 0 && deps.serverRepo.findByName(s.serverName)?.type === 'agent')
    .map((s) => s.id);
}

export interface EverywhereDeps extends AgentHostsDeps {
  local: ConversationRunners;
  /** Servers the user said to go on without, if they cannot be reached. */
  accepted: ReadonlySet<string>;
  log(line: string): void;
}

/**
 * The runners of every machine, for a command run while the hub is stopped. What each agent server holds is listed there
 * (a conversation the hub no longer has may still have its runner). A server that cannot be listed or reached makes the
 * look fail (nothing is taken as stopped), unless the user named it.
 */
export function runnersEverywhere(deps: EverywhereDeps): ConversationRunners {
  /** Where a conversation the hub has no record of was found. */
  const found = new Map<number, ServerConfig>();
  async function reachable<T>(server: ServerConfig, gone: T, ask: () => Promise<T>): Promise<T> {
    try {
      return await ask();
    } catch (err) {
      if (err instanceof SessionError && err.code === 'agent_outdated') return gone;
      if (!(err instanceof AgentUnreachableError) || !deps.accepted.has(server.name)) throw err;
      deps.log(`${server.name} cannot be reached, its conversations are not checked (accepted)`);
      return gone;
    }
  }
  function on<T>(sessionId: number, gone: T, ask: (runners: ConversationRunners | IRunnerHost) => Promise<T>): Promise<T> {
    const server = agentServerOf(deps, sessionId) ?? found.get(sessionId);
    return server ? reachable(server, gone, () => ask(agentHostOf(deps, server))) : ask(deps.local);
  }
  return {
    async storedSessionIds() {
      for (const server of deps.serverRepo.findAll().filter((s) => s.type === 'agent')) {
        for (const id of await reachable(server, [], () => storedOn(deps, server))) {
          if (!deps.sessions.identity(id)) found.set(id, server);
        }
      }
      return [...new Set([...await deps.local.storedSessionIds(), ...remoteSessionIds(deps), ...found.keys()])];
    },
    whatRuns: (id) => on(id, null, (runners) => runners.whatRuns(id)),
    isRunning: (id) => on(id, false, (runners) => runners.isRunning(id)),
    probe: (id) => on(id, null, (runners) => runners.probe(id)),
    stop: (id, ifIdle) => on(id, undefined, (runners) => runners.stop(id, ifIdle)),
  };
}
