import type { ClientKind } from '../../types/client';

export type ClaimOutcome =
  | { ok: true; token: string }
  | { ok: false; reason: 'invalidCode' | 'failed' }
  | { ok: false; reason: 'tooManyAttempts'; minutes: number };

/** Not `api()`: there is no token yet, and a refusal here must not clear one. */
export async function claimPairingCode(device: { code: string; name: string; kind: ClientKind }): Promise<ClaimOutcome> {
  try {
    const response = await fetch('/api/pairing/claim', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(device),
    });
    const body = await response.json() as { token?: string; error?: string; retryAfterSeconds?: number };
    if (response.ok && body.token) return { ok: true, token: body.token };
    if (body.error === 'too_many_attempts') {
      return { ok: false, reason: 'tooManyAttempts', minutes: Math.ceil((body.retryAfterSeconds ?? 60) / 60) };
    }
    return { ok: false, reason: body.error === 'invalid_code' ? 'invalidCode' : 'failed' };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}
