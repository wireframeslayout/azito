import type { ClientScope } from '../../shared/auth/Principal';

export const CLIENT_KINDS = ['browser', 'mobile', 'desktop', 'cli', 'other'] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

/** A registered device. Carries no credential: a token is only ever returned by the call that issues it. */
export interface Client {
  id: number;
  name: string;
  kind: ClientKind;
  scope: ClientScope;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface NewClient {
  name: string;
  kind: ClientKind;
  scope: ClientScope;
}

/** What authentication reads for one client: its scope and the hashes that are still valid. */
export interface ClientCredentials {
  scope: ClientScope;
  tokenHashes: string[];
  /** `lastUsedAt` is old enough to be written again. */
  isLastUseStale: boolean;
}
