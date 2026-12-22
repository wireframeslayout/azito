import type { Database } from 'better-sqlite3';

/** The staging files this hub made on each server: the proof that a leftover is one of ours. */
export class SqliteUploadStagingRepository {
  constructor(private readonly db: Database) {}

  add(serverName: string, path: string): void {
    this.db.prepare('INSERT INTO upload_staging (server_name, path) VALUES (?, ?)').run(serverName, path);
  }

  remove(serverName: string, path: string): void {
    this.db.prepare('DELETE FROM upload_staging WHERE server_name = ? AND path = ?').run(serverName, path);
  }

  list(serverName: string): string[] {
    const rows = this.db.prepare('SELECT path FROM upload_staging WHERE server_name = ?').all(serverName) as Array<{ path: string }>;
    return rows.map((row) => row.path);
  }
}
