import crypto from 'crypto';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import type { Principal } from '../../shared/auth/Principal';
import { clientTokenFormat } from '../../shared/auth/resolvePrincipal';
import type { Client, NewClient } from './Client';
import type { ClientConnections } from './ClientConnections';
import type { SqliteClientRepository } from './SqliteClientRepository';

export interface IssuedClient {
  client: Client;
  /** The only time the plaintext token exists outside the device. */
  token: string;
}

function hashSecret(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

function newSecret(): { secret: string; hash: string } {
  const secret = crypto.randomBytes(32).toString('hex');
  return { secret, hash: hashSecret(secret).toString('hex') };
}

/** What was registered for a device and must not outlive its credential (push subscriptions). */
export interface ClientRegistrations {
  deleteByClient(clientId: number): void;
}

export class ClientService {
  constructor(
    private repo: SqliteClientRepository,
    private connections: ClientConnections,
    private auditLogService: AuditLogService,
    private registrations: ClientRegistrations,
  ) {}

  register(fields: NewClient, actor: Principal): IssuedClient {
    const { secret, hash } = newSecret();
    const id = this.repo.create(fields, hash);
    this.audit(actor, 'client.registered', { clientId: id, kind: fields.kind, scope: fields.scope });
    return { client: this.mustFind(id), token: clientTokenFormat.format(id, secret) };
  }

  list(): Client[] {
    return this.repo.findAll();
  }

  find(id: number): Client | null {
    return this.repo.findById(id);
  }

  rename(id: number, name: string, actor: Principal): Client {
    this.repo.rename(id, name);
    this.audit(actor, 'client.renamed', { clientId: id });
    return this.mustFind(id);
  }

  revoke(id: number, actor: Principal): Client {
    this.repo.revoke(id, 'client_revoked');
    this.dropAccess(id);
    this.audit(actor, 'client.revoked', { clientId: id });
    return this.mustFind(id);
  }

  /** Replaces the token of a client that is not revoked (the caller checks); the old one stops working at once. */
  reissueToken(id: number, actor: Principal): IssuedClient {
    const { secret, hash } = newSecret();
    this.repo.replaceToken(id, hash, 'reissued');
    this.dropAccess(id);
    this.audit(actor, 'client.token_reissued', { clientId: id });
    return { client: this.mustFind(id), token: clientTokenFormat.format(id, secret) };
  }

  private dropAccess(id: number): void {
    this.connections.closeAll(id);
    this.registrations.deleteByClient(id);
  }

  authenticate(id: number, secret: string): Principal | null {
    const credentials = this.repo.findCredentials(id);
    const provided = hashSecret(secret);
    const matches = credentials?.tokenHashes.some((hash) => {
      const stored = Buffer.from(hash, 'hex');
      return stored.length === provided.length && crypto.timingSafeEqual(stored, provided);
    });
    if (!credentials || !matches) {
      this.auditRejected(id);
      return null;
    }
    if (credentials.isLastUseStale) this.repo.markUsed(id);
    return { class: 'client', id, scope: credentials.scope };
  }

  /** Only for a client that exists: a caller guessing ids must not be able to grow the audit log without bound. */
  private auditRejected(id: number): void {
    if (this.repo.findById(id)) this.audit({ class: 'client', id }, 'client_token.rejected', { clientId: id });
  }

  private mustFind(id: number): Client {
    const client = this.repo.findById(id);
    if (!client) throw new Error(`client ${id} does not exist`);
    return client;
  }

  /** Best-effort, like every audit write: the change (or refusal) it records has already happened. */
  private audit(actor: Principal, event: string, detail: Record<string, unknown>): void {
    try {
      this.auditLogService.record({ actorClass: actor.class, actorId: actor.id ?? null, event, detail });
    } catch (err) {
      console.error(`[ClientService] audit log write failed for ${event}:`, err);
    }
  }
}
