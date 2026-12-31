import { HubRolledBackError } from '../api/hubVersion';
import { ClientRefusedError } from '../api/operatorRequired';
import { failureOf } from './failureReason';

/**
 * How a change sent with `apiWithStatus()` ended. `refused`: the answer shows the hub did not do it. `unknown`: it may
 * or may not have been done (no answer, or the hub lost the agent or the daemon while doing it).
 */
export type RequestOutcome<T> =
  | { kind: 'ok'; body: T }
  | { kind: 'refused'; body: T; reason: string }
  | { kind: 'unknown'; reason: string };

/** `agent_unreachable` reasons under which the request was never sent (the breaker is open, the connection refused). */
const NOT_SENT = ['circuit_open', 'refused'];
/** Mux reasons under which no command ran. `daemon_unreachable` is not one: the hub also says it for a connection lost mid-call. */
const MUX_NOT_USED = ['driver_not_registered', 'protocol_incompatible', 'not_installed', 'unsupported_os', 'binary_missing', 'app_control_blocked'];
/** 501 codes the hub checks before it does anything. */
const UNSUPPORTED = ['unsupported_os', 'unsupported_host', 'git_not_found'];

function wasNotDone(status: number, body: unknown): boolean {
  const { error, reason, code, created } = (body ?? {}) as { error?: unknown; reason?: unknown; code?: unknown; created?: unknown };
  // The hub says so itself: it turned the request down before asking anything of the host.
  if (created === false) return true;
  if (error === 'agent_unreachable') return NOT_SENT.includes(String(reason));
  if (error === 'mux_driver_unavailable' || error === 'mux_kind_unavailable') return MUX_NOT_USED.includes(String(reason));
  if (status === 501) return error === 'mux_operation_unsupported' || UNSUPPORTED.includes(String(code));
  // A 4xx turns the request down; a 5xx can come from any point of the work.
  return status >= 400 && status < 500;
}

export async function outcomeOf<T>(request: Promise<{ status: number; body: T }>): Promise<RequestOutcome<T>> {
  let answer: { status: number; body: T };
  try {
    answer = await request;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    // Refused for lack of rights, or given up here before sending: nothing was done, which is not the same as not knowing.
    if (err instanceof ClientRefusedError || (err instanceof HubRolledBackError && !err.sent)) return { kind: 'refused', body: { error: reason } as T, reason };
    return { kind: 'unknown', reason };
  }
  const { status, body } = answer;
  const worded = await failureOf(Promise.resolve(body));
  if (status < 400 && worded === null) return { kind: 'ok', body };
  const reason = worded ?? `HTTP ${status}`;
  return wasNotDone(status, body) ? { kind: 'refused', body, reason } : { kind: 'unknown', reason };
}
