/**
 * The browser of an agent server, asked of the agent. A list that could not be read is a failure
 * with its reason, never an empty one.
 */
import { contract, type RouteResponse } from '@azito/contract';
import type { ServerConfig } from '../servers/Server';

const TIMEOUT_MS = 5_000;

type BrowserStatus = RouteResponse<'GET /api/browser/status'>;

export interface AgentBrowserStatusFailure {
  code: 'agent_outdated' | 'unreachable' | 'timeout' | 'failed';
  error: string;
}

export type AgentBrowserStatus = { status: BrowserStatus } | { failure: AgentBrowserStatusFailure };

function failure(code: AgentBrowserStatusFailure['code'], error: string): AgentBrowserStatus {
  return { failure: { code, error } };
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === 'TimeoutError';
}

function timedOut(): AgentBrowserStatus {
  return failure('timeout', 'The agent did not answer in time.');
}

export async function fetchAgentBrowserStatus(srv: ServerConfig): Promise<AgentBrowserStatus> {
  if (!srv.host || !srv.agentPort) return failure('unreachable', 'The agent has no address.');
  let res: Response;
  let body: unknown;
  try {
    res = await fetch(`http://${srv.host}:${srv.agentPort}/api/browser/status`, {
      headers: srv.agentToken ? { authorization: `Bearer ${srv.agentToken}` } : {},
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return isTimeout(err) ? timedOut() : failure('unreachable', 'The agent cannot be reached.');
  }
  if (res.status === 404) return failure('agent_outdated', 'The agent is too old to list its browsers. Update the agent.');
  if (!res.ok) return failure('failed', `The agent could not list its browsers (HTTP ${res.status}).`);
  try {
    body = await res.json();
  } catch (err) {
    // The time limit covers the body too.
    if (isTimeout(err)) return timedOut();
    return failure('failed', 'The agent answered with a list that cannot be read.');
  }
  const parsed = contract['GET /api/browser/status'].response.safeParse(body);
  if (!parsed.success) return failure('failed', 'The agent answered with a list that cannot be read.');
  return { status: parsed.data };
}
