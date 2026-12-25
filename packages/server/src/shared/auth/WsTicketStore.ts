import crypto from 'crypto';
import type { Principal } from './Principal';

/** The ticket goes into a URL, which logs may keep, so it is short lived and spent on first use. */
export const WS_TICKET_TTL_MS = 30_000;
/** The DevTools frontend loads its whole application between being handed the URL and opening the socket. */
export const DEVTOOLS_TICKET_TTL_MS = 60_000;
const MAX_PENDING = 1000;

/** Where a client's open things are kept for revocation to cut; satisfied by modules/clients' ClientConnections. */
export interface RevocationHolder {
  add(clientId: number, cut: () => void): () => void;
}

interface Pending {
  principal: Principal;
  /** The `mode` of the `/ws` URL it opens; null is the terminal, which names none. */
  mode: string | null;
  expiresAt: number;
  release: () => void;
}

/**
 * One-time credentials for opening a `/ws` connection. Kept in memory: they live for seconds, a restarted hub has no open sockets,
 * and the screen asks for a new one before every connection.
 */
export class WsTicketStore {
  private pending = new Map<string, Pending>();

  constructor(private holder: RevocationHolder, private now: () => number = Date.now) {}

  issue(principal: Principal, mode: string | null, ttlMs: number = WS_TICKET_TTL_MS): string {
    this.prune();
    const ticket = crypto.randomBytes(32).toString('hex');
    // Revoking the client (or re-issuing its token) takes its unused tickets with it.
    const release = principal.class === 'client'
      ? this.holder.add(principal.id!, () => { this.pending.delete(ticket); })
      : () => undefined;
    this.pending.set(ticket, { principal, mode, expiresAt: this.now() + ttlMs, release });
    return ticket;
  }

  /** Spends the ticket. Null when it is unknown, already used, expired, or was issued for another kind of socket. */
  redeem(ticket: string, mode: string | null): Principal | null {
    const entry = this.pending.get(ticket);
    if (!entry) return null;
    this.drop(ticket, entry);
    return entry.expiresAt > this.now() && entry.mode === mode ? entry.principal : null;
  }

  private drop(ticket: string, entry: Pending): void {
    this.pending.delete(ticket);
    entry.release();
  }

  private prune(): void {
    for (const [ticket, entry] of this.pending) {
      if (entry.expiresAt <= this.now() || this.pending.size >= MAX_PENDING) this.drop(ticket, entry);
    }
  }
}
