import type { SqliteDatabase } from '../../shared/db/Database';
import type { ClientScope } from '../../shared/auth/Principal';

export type PairingCloseReason = 'used' | 'replaced' | 'exhausted';

export interface PairingCodeRecord {
  id: number;
  codeHash: string;
  scope: ClientScope;
  expiresAt: number;
  closedReason: PairingCloseReason | null;
  clientId: number | null;
}

interface PairingRow {
  id: number;
  code_hash: string;
  scope: ClientScope;
  expires_at: number;
  closed_reason: PairingCloseReason | null;
  client_id: number | null;
}

/** Closed or expired codes are kept this long, so that the screen that issued one can still learn what became of it. */
const RETENTION_MS = 24 * 60 * 60 * 1000;

function toRecord(row: PairingRow): PairingCodeRecord {
  return {
    id: row.id, codeHash: row.code_hash, scope: row.scope, expiresAt: row.expires_at,
    closedReason: row.closed_reason, clientId: row.client_id,
  };
}

export class SqlitePairingCodeRepository {
  constructor(private db: SqliteDatabase) {}

  /** There is one code at a time: issuing closes the one before, so the wrong-entry limit of a code bounds all guessing. */
  replaceActive(codeHash: string, scope: ClientScope, expiresAt: number, now: number): number {
    return this.db.transaction(() => {
      this.db.prepare("UPDATE pairing_codes SET closed_at = ?, closed_reason = 'replaced' WHERE closed_at IS NULL").run(now);
      this.db.prepare('DELETE FROM pairing_codes WHERE expires_at < ?').run(now - RETENTION_MS);
      const result = this.db.prepare('INSERT INTO pairing_codes (code_hash, scope, expires_at) VALUES (?, ?, ?)')
        .run(codeHash, scope, expiresAt);
      return Number(result.lastInsertRowid);
    })();
  }

  findActive(now: number): PairingCodeRecord | null {
    const row = this.db.prepare('SELECT * FROM pairing_codes WHERE closed_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1')
      .get(now) as PairingRow | undefined;
    return row ? toRecord(row) : null;
  }

  findById(id: number): PairingCodeRecord | null {
    const row = this.db.prepare('SELECT * FROM pairing_codes WHERE id = ?').get(id) as PairingRow | undefined;
    return row ? toRecord(row) : null;
  }

  /** True when this entry was the last one the code allowed. */
  recordFailure(id: number, limit: number, now: number): boolean {
    this.db.prepare('UPDATE pairing_codes SET failed_attempts = failed_attempts + 1 WHERE id = ?').run(id);
    const giveUp = "UPDATE pairing_codes SET closed_at = ?, closed_reason = 'exhausted' WHERE id = ? AND closed_at IS NULL AND failed_attempts >= ?";
    return this.db.prepare(giveUp).run(now, id, limit).changes === 1;
  }

  /** False when the code was already closed: a code is spent once. */
  consume(id: number, now: number): boolean {
    const spend = "UPDATE pairing_codes SET closed_at = ?, closed_reason = 'used' WHERE id = ? AND closed_at IS NULL";
    return this.db.prepare(spend).run(now, id).changes === 1;
  }

  setClient(id: number, clientId: number): void {
    this.db.prepare('UPDATE pairing_codes SET client_id = ? WHERE id = ?').run(clientId, id);
  }
}
