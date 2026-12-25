export type ClientKind = 'browser' | 'mobile' | 'desktop' | 'cli' | 'other';
export type ClientScope = 'operator' | 'read';

export interface Client {
  id: number;
  name: string;
  kind: ClientKind;
  scope: ClientScope;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** `GET /api/auth/me`: whose token this screen is using. */
export type AuthSelf = { kind: 'operator' } | { kind: 'client'; client: Client; readableRoutes?: string[] };

export type PairingCodeStatus = 'pending' | 'used' | 'replaced' | 'exhausted' | 'expired';

export interface IssuedPairingCode {
  id: number;
  code: string;
  scope: ClientScope;
  ttlSeconds: number;
}
