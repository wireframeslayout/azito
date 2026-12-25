import type { SqliteDatabase } from '../../shared/db/Database';

export interface SessionKeyRecord {
  id: number;
  sessionId: number;
  generation: number;
  runnerInstance: number;
  projectId: number;
  serverName: string;
  secretHash: string;
  expiresAt: string;
  revokedAt: string | null;
}

export type NewSessionKey = Omit<SessionKeyRecord, 'id' | 'revokedAt'> & { issuedAt: string };

/** `server_removed` is written by the trigger of migration 095. */
export type RevokeReason = 'replaced' | 'runner_ended' | 'archived' | 'handed_back' | 'window_gone';

interface Row {
  id: number;
  session_id: number;
  generation: number;
  runner_instance: number;
  project_id: number;
  server_name: string;
  secret_hash: string;
  expires_at: string;
  revoked_at: string | null;
}

export class SqliteSessionKeyRepository {
  constructor(private readonly db: SqliteDatabase) {}

  insert(key: NewSessionKey): number {
    const result = this.db.prepare(
      `INSERT INTO session_tokens (session_id, generation, runner_instance, project_id, server_name, secret_hash, issued_at, expires_at)
       VALUES (@sessionId, @generation, @runnerInstance, @projectId, @serverName, @secretHash, @issuedAt, @expiresAt)`,
    ).run(key);
    return Number(result.lastInsertRowid);
  }

  find(id: number): SessionKeyRecord | null {
    const row = this.db.prepare('SELECT * FROM session_tokens WHERE id = ?').get(id) as Row | undefined;
    if (!row) return null;
    return {
      id: row.id,
      sessionId: row.session_id,
      generation: row.generation,
      runnerInstance: row.runner_instance,
      projectId: row.project_id,
      serverName: row.server_name,
      secretHash: row.secret_hash,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
    };
  }

  /** The keys of a conversation that are still good; with `runnerInstance`, only that runner's. */
  revoke(sessionId: number, reason: RevokeReason, at: string, runnerInstance: number | null = null): void {
    this.db.prepare(
      `UPDATE session_tokens SET revoked_at = @at, revoked_reason = @reason
       WHERE session_id = @sessionId AND revoked_at IS NULL AND (@runnerInstance IS NULL OR runner_instance = @runnerInstance)`,
    ).run({ sessionId, reason, at, runnerInstance });
  }

  /** The keys of that runner; an expired one is good again, a revoked one never is. */
  extend(sessionId: number, generation: number, runnerInstance: number, expiresAt: string): void {
    this.db.prepare(
      `UPDATE session_tokens SET expires_at = ?
       WHERE session_id = ? AND generation = ? AND runner_instance = ? AND revoked_at IS NULL`,
    ).run(expiresAt, sessionId, generation, runnerInstance);
  }
}
