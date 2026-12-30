import type { Principal } from '../shared/auth/Principal';
import { clientTokenFormat, type ClientTokenVerifier } from '../shared/auth/resolvePrincipal';
import type { ClientConnections } from '../modules/clients/ClientConnections';
import type { WsTicketStore } from '../shared/auth/WsTicketStore';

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
  tickets: WsTicketStore;
}

/**
 * A `read` client only gets the notification stream. Terminal, browser and devtools sockets take input, and the task log stream
 * carries what the task log routes do (see shared/auth/clientReadRoutes.ts). The mode must be asked for exactly: any other value
 * falls through to the terminal.
 */
export function mayOpen(principal: Principal, mode: string | null): boolean {
  return principal.class !== 'client' || principal.scope === 'operator' || mode === 'events';
}

/** The `token` query parameter (UI token or client token; task tokens have no WebSocket), accepted through v0.14 beside tickets. */
function principalOfToken(token: string | null, deps: WsAuthDeps): Principal | null {
  const header = token ? `Bearer ${token}` : undefined;
  const clientToken = clientTokenFormat.parseHeader(header);
  if (clientToken) return deps.clients.authenticate(clientToken.subjectId, clientToken.secret);
  return deps.verifyUiToken(header) ? { class: 'operator' } : null;
}

/**
 * Authenticates a `/ws` connection by its one-time `ticket` (or the older `token`) and keeps a client's socket where revocation can
 * reach it. Returns who was admitted, or null after closing a refused one.
 */
export function admitWebSocket(socket: AdmittedSocket, url: URL, deps: WsAuthDeps): Principal | null {
  const mode = url.searchParams.get('mode');
  const ticket = url.searchParams.get('ticket');
  const principal = ticket === null
    ? principalOfToken(url.searchParams.get('token'), deps)
    : deps.tickets.redeem(ticket, mode);
  if (!principal || !mayOpen(principal, mode)) {
    socket.close(1008, principal ? 'Forbidden' : 'Unauthorized');
    return null;
  }
  if (principal.class === 'client') socket.on('close', deps.connections.add(principal.id!, () => cutSocket(socket)));
  return principal;
}
