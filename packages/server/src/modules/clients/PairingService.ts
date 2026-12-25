import crypto from 'crypto';
import type { AuditLogService } from '../../shared/audit/AuditLogService';
import { OPERATOR_PRINCIPAL, type ClientScope, type Principal } from '../../shared/auth/Principal';
import type { NewClient } from './Client';
import type { ClientService, IssuedClient } from './ClientService';
import type { PairingAttemptLimiter } from './PairingAttemptLimiter';
import { formatPairingCode, generatePairingCode, hashPairingCode, normalizePairingCode } from './pairingCodeFormat';
import type { PairingCodeRecord, SqlitePairingCodeRepository } from './SqlitePairingCodeRepository';

export const PAIRING_CODE_TTL_MS = 5 * 60 * 1000;
/** Wrong entries, from anyone, after which the code is given up. Higher than one peer's limit, so one peer cannot spend it alone. */
export const PAIRING_CODE_MAX_FAILURES = 20;

export interface IssuedPairingCode {
  id: number;
  /** The only time the code exists outside the person's hands. */
  code: string;
  scope: ClientScope;
  ttlSeconds: number;
}

export type PairingCodeStatus = 'pending' | 'used' | 'replaced' | 'exhausted' | 'expired';

export type ClaimResult =
  | { ok: true; issued: IssuedClient }
  | { ok: false; reason: 'invalid_code' }
  | { ok: false; reason: 'too_many_attempts'; retryAfterSeconds: number };

export class PairingService {
  constructor(
    private repo: SqlitePairingCodeRepository,
    private clientService: ClientService,
    private limiter: PairingAttemptLimiter,
    private auditLogService: AuditLogService,
    private now: () => number = Date.now,
  ) {}

  issue(scope: ClientScope, actor: Principal): IssuedPairingCode {
    const code = generatePairingCode();
    const now = this.now();
    const id = this.repo.replaceActive(hashPairingCode(code).toString('hex'), scope, now + PAIRING_CODE_TTL_MS, now);
    this.audit(actor, 'pairing_code.issued', { pairingCodeId: id, scope });
    return { id, code: formatPairingCode(code), scope, ttlSeconds: PAIRING_CODE_TTL_MS / 1000 };
  }

  status(id: number): { status: PairingCodeStatus; clientId: number | null } | null {
    const record = this.repo.findById(id);
    if (!record) return null;
    const open: PairingCodeStatus = record.expiresAt > this.now() ? 'pending' : 'expired';
    return { status: record.closedReason ?? open, clientId: record.clientId };
  }

  /** `peer` identifies who is guessing. The scope comes from the code, never from the claiming device. */
  claim(input: string, device: Pick<NewClient, 'name' | 'kind'>, peer: string): ClaimResult {
    const retryAfterSeconds = this.limiter.retryAfterSeconds(peer);
    if (retryAfterSeconds > 0) return { ok: false, reason: 'too_many_attempts', retryAfterSeconds };

    const now = this.now();
    const active = this.repo.findActive(now);
    if (!active || !matches(active, input) || !this.repo.consume(active.id, now)) {
      this.reject(active, peer, now);
      return { ok: false, reason: 'invalid_code' };
    }
    const issued = this.clientService.register({ ...device, scope: active.scope }, OPERATOR_PRINCIPAL);
    this.repo.setClient(active.id, issued.client.id);
    return { ok: true, issued };
  }

  private reject(active: PairingCodeRecord | null, peer: string, now: number): void {
    this.limiter.recordFailure(peer);
    if (!active) return;
    if (this.repo.recordFailure(active.id, PAIRING_CODE_MAX_FAILURES, now)) {
      this.audit(OPERATOR_PRINCIPAL, 'pairing_code.exhausted', { pairingCodeId: active.id });
    }
  }

  /** Best-effort, like every audit write. */
  private audit(actor: Principal, event: string, detail: Record<string, unknown>): void {
    try {
      this.auditLogService.record({ actorClass: actor.class, actorId: actor.id ?? null, event, detail });
    } catch (err) {
      console.error(`[PairingService] audit log write failed for ${event}:`, err);
    }
  }
}

function matches(active: PairingCodeRecord, input: string): boolean {
  const stored = Buffer.from(active.codeHash, 'hex');
  const provided = hashPairingCode(normalizePairingCode(input));
  return stored.length === provided.length && crypto.timingSafeEqual(stored, provided);
}
