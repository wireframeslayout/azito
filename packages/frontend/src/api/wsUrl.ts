import { callApiWithStatus } from './contractClient';
import { ClientRefusedError } from './operatorRequired';

/** A hub that has not answered by then is treated like a dropped connection, so that the caller's retry goes on. */
export const TICKET_TIMEOUT_MS = 10_000;

/**
 * A `/ws` URL with a one-time ticket, so that no long-lived token is written where URLs are (logs, proxies). The ticket is spent by
 * the connection it opens: every (re)connect asks for a new one.
 */
export async function buildWsUrl(params: Record<string, string>, signal?: AbortSignal): Promise<string> {
  const answer = await callApiWithStatus('POST /api/ws-ticket', { body: { mode: params.mode ?? null } }, { signal });
  const body = answer.body as { ticket?: string };
  if (!body.ticket) throw new Error('The hub did not issue a WebSocket ticket');
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}/ws?${new URLSearchParams({ ...params, ticket: body.ticket })}`;
}

interface SocketHandlers {
  /** Called right after the socket is made: attach every listener here. */
  onSocket: (socket: WebSocket) => void;
  /** No socket was made. `refused`: this device may not open it, so asking again is pointless. */
  onFailure: (refused: boolean) => void;
}

/**
 * Opens a `/ws` connection once its ticket has arrived. The returned function gives up before that, ending the ticket request
 * (it does not close a socket).
 */
export function openSocket(params: Record<string, string>, { onSocket, onFailure }: SocketHandlers): () => void {
  const request = new AbortController();
  let cancelled = false;
  const timeout = setTimeout(() => request.abort(), TICKET_TIMEOUT_MS);
  buildWsUrl(params, request.signal).then(
    (url) => { if (!cancelled) onSocket(new WebSocket(url)); },
    (err: unknown) => { if (!cancelled) onFailure(err instanceof ClientRefusedError); },
  ).finally(() => clearTimeout(timeout));
  return () => {
    cancelled = true;
    clearTimeout(timeout);
    request.abort();
  };
}
