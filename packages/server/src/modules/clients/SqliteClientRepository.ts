import type { SqliteDatabase } from '../../shared/db/Database';
import type { ClientScope } from '../../shared/auth/Principal';
import type { Client, ClientCredentials, ClientKind, NewClient } from './Client';

/** `last_used_at` is written at most this often per client: every request would otherwise take SQLite's write lock. */
const LAST_USED_INTERVAL = '-60 seconds';

interface ClientRow {
  id: number;
  name: string;
  kind: ClientKind;
  scope: ClientScope;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

function toClient(row: ClientRow): Client {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    scope: row.scope,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

export class SqliteClientRepository {
  constructor(private db: SqliteDatabase) {}

  create(fields: NewClient, tokenHash: string): number {
    return this.db.transaction(() => {
      const result = this.db.prepare('INSERT INTO clients (name, kind, scope) VALUES (?, ?, ?)')
        .run(fields.name, fields.kind, fields.scope);
      const id = Number(result.lastInsertRowid);
      this.insertToken(id, tokenHash);
      return id;
    })();
  }

  findById(id: number): Client | null {
    const row = this.db.prepare('SELECT * FROM clients WHERE id = ?').get(id) as ClientRow | undefined;
    return row ? toClient(row) : null;
  }

  findAll(): Client[] {
    return (this.db.prepare('SELECT * FROM clients ORDER BY id').all() as ClientRow[]).map(toClient);
  }

  rename(id: number, name: string): void {
    this.db.prepare('UPDATE clients SET name = ? WHERE id = ?').run(name, id);
  }

  revoke(id: number, reason: string): void {
    this.db.transaction(() => {
      this.db.prepare("UPDATE clients SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL").run(id);
      this.revokeTokens(id, reason);
    })();
  }

  replaceToken(id: number, tokenHash: string, reason: string): void {
    this.db.transaction(() => {
      this.revokeTokens(id, reason);
      this.insertToken(id, tokenHash);
    })();
  }

  /** Null when the client is unknown, revoked, or has no valid token. */
  findCredentials(id: number): ClientCredentials | null {
    const rows = this.db.prepare(`
      SELECT c.scope, t.token_hash,
             (c.last_used_at IS NULL OR c.last_used_at <= datetime('now', ?)) AS stale
      FROM clients c JOIN client_tokens t ON t.client_id = c.id
      WHERE c.id = ? AND c.revoked_at IS NULL AND t.revoked_at IS NULL
    `).all(LAST_USED_INTERVAL, id) as { scope: ClientScope; token_hash: string; stale: number }[];
    if (rows.length === 0) return null;
    return { scope: rows[0].scope, tokenHashes: rows.map((r) => r.token_hash), isLastUseStale: rows[0].stale === 1 };
  }

  markUsed(id: number): void {
    this.db.prepare("UPDATE clients SET last_used_at = datetime('now') WHERE id = ?").run(id);
  }

  private insertToken(clientId: number, tokenHash: string): void {
    this.db.prepare('INSERT INTO client_tokens (client_id, token_hash) VALUES (?, ?)').run(clientId, tokenHash);
  }

  private revokeTokens(clientId: number, reason: string): void {
    this.db.prepare("UPDATE client_tokens SET revoked_at = datetime('now'), revoke_reason = ? WHERE client_id = ? AND revoked_at IS NULL")
      .run(reason, clientId);
  }
}
