import type { Principal } from '../shared/auth/Principal';
import { clientTokenFormat, type ClientTokenVerifier } from '../shared/auth/resolvePrincipal';
import type { ClientConnections } from '../modules/clients/ClientConnections';

/** The part of a `ws` WebSocket needed to admit, refuse and cut it. */
export interface AdmittedSocket {
  close(code: number, reason: string): void;
  terminate(): void;
  removeAllListeners(event: 'message'): unknown;
  on(event: 'close', listener: () => void): unknown;
}

function cutSocket(socket: AdmittedSocket): void {
  // Frames already received are still handed to the listeners after `terminate()`, so those go first.
  socket.removeAllListeners('message');
  socket.close(1008, 'Revoked');
  // Not left to the closing handshake: until the peer answers it (or `ws` gives up, 30 s), its frames are still delivered.
  socket.terminate();
}

export interface WsAuthDeps {
  verifyUiToken: (authHeader: string | undefined) => boolean;
  clients: ClientTokenVerifier;
  connections: ClientConnections;
}

/**
 * A `read` client only gets the notification stream. Terminal, browser and devtools sockets take input, and the task log stream
 * carries what the task log routes do (see shared/auth/clientReadRoutes.ts). The mode must be asked for exactly: any other value
 * falls through to the terminal.
 */
function mayOpen(principal: Principal, mode: string | null): boolean {
  return principal.class !== 'client' || principal.scope === 'operator' || mode === 'events';
}

/**
 * Authenticates a `/ws` connection by its `token` query parameter (UI token or client token; task tokens have no WebSocket) and
 * keeps a client's socket where revocation can reach it. Returns false after closing a refused one.
 */
export function admitWebSocket(socket: AdmittedSocket, url: URL, deps: WsAuthDeps): boolean {
  const token = url.searchParams.get('token');
  const header = token ? `Bearer ${token}` : undefined;
  const clientToken = clientTokenFormat.parseHeader(header);
  if (!clientToken) {
    if (deps.verifyUiToken(header)) return true;
    socket.close(1008, 'Unauthorized');
    return false;
  }
  const principal = deps.clients.authenticate(clientToken.subjectId, clientToken.secret);
  if (!principal || !mayOpen(principal, url.searchParams.get('mode'))) {
    socket.close(1008, principal ? 'Forbidden' : 'Unauthorized');
    return false;
  }
  socket.on('close', deps.connections.add(clientToken.subjectId, () => cutSocket(socket)));
  return true;
}
