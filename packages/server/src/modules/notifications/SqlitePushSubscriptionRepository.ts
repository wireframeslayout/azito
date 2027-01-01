import type { SqliteDatabase } from '../../shared/db/Database';

export interface PushSubscriptionRecord {
  id: number;
  endpoint: string;
  keysP256dh: string;
  keysAuth: string;
  createdAt: string;
  lang: string;
  /** The device that registered it; null for the UI token. */
  clientId: number | null;
}

interface PushSubscriptionRow {
  id: number;
  endpoint: string;
  keys_p256dh: string;
  keys_auth: string;
  created_at: string;
  lang: string;
  client_id: number | null;
}

export class SqlitePushSubscriptionRepository {
  private listStmt;
  private createStmt;
  private deleteStmt;
  private deleteByClientStmt;
  private findByEndpointStmt;

  constructor(private db: SqliteDatabase) {
    this.listStmt = db.prepare('SELECT * FROM push_subscriptions ORDER BY created_at');
    this.createStmt = db.prepare(
      'INSERT OR REPLACE INTO push_subscriptions (endpoint, keys_p256dh, keys_auth, lang, client_id) VALUES (?, ?, ?, ?, ?)',
    );
    this.deleteStmt = db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?');
    this.deleteByClientStmt = db.prepare('DELETE FROM push_subscriptions WHERE client_id = ?');
    this.findByEndpointStmt = db.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?');
  }

  findAll(): PushSubscriptionRecord[] {
    return (this.listStmt.all() as PushSubscriptionRow[]).map((r) => this.toEntity(r));
  }

  findByEndpoint(endpoint: string): PushSubscriptionRecord | null {
    const row = this.findByEndpointStmt.get(endpoint) as PushSubscriptionRow | undefined;
    return row ? this.toEntity(row) : null;
  }

  // endpoint is UNIQUE + INSERT OR REPLACE (migration 011), so duplicates are
  // impossible. Rows that 404/410 are pruned by PushNotificationService on send;
  // rows that persistently 400/403 (e.g. VAPID mismatch) are NOT auto-pruned —
  // they remain harmless until the client re-subscribes with a fresh endpoint.
  /** `clientId`: the device that registered it, so that revoking the device ends its notifications; null for the UI token. */
  create(endpoint: string, p256dh: string, auth: string, lang: string, clientId: number | null): void {
    this.createStmt.run(endpoint, p256dh, auth, lang, clientId);
  }

  deleteByClient(clientId: number): void {
    this.deleteByClientStmt.run(clientId);
  }

  deleteByEndpoint(endpoint: string): void {
    this.deleteStmt.run(endpoint);
  }

  private toEntity(row: PushSubscriptionRow): PushSubscriptionRecord {
    return {
      id: row.id,
      endpoint: row.endpoint,
      keysP256dh: row.keys_p256dh,
      keysAuth: row.keys_auth,
      createdAt: row.created_at,
      lang: row.lang,
      clientId: row.client_id,
    };
  }
}
