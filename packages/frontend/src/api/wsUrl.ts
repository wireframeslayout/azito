import { apiWithStatus } from './client';
import { ClientRefusedError } from './operatorRequired';

/**
 * A `/ws` URL with a one-time ticket, so that no long-lived token is written where URLs are (logs, proxies). The ticket is spent by
 * the connection it opens: every (re)connect asks for a new one.
 */
export async function buildWsUrl(params: Record<string, string>): Promise<string> {
  const { body } = await apiWithStatus<{ ticket?: string }>('/ws-ticket', {
    method: 'POST', body: JSON.stringify({ mode: params.mode ?? null }),
  });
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

/** Opens a `/ws` connection once its ticket has arrived. The returned function gives up before that (it does not close a socket). */
export function openSocket(params: Record<string, string>, { onSocket, onFailure }: SocketHandlers): () => void {
  let cancelled = false;
  buildWsUrl(params).then(
    (url) => { if (!cancelled) onSocket(new WebSocket(url)); },
    (err: unknown) => { if (!cancelled) onFailure(err instanceof ClientRefusedError); },
  );
  return () => { cancelled = true; };
}
