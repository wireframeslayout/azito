import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

// Both sides prove they hold the key without sending it: a Windows pipe name can be taken by another user, and a hub
// must not hand its key (or its commands) to whoever answers there. The two proofs are labelled so that one cannot be
// replayed as the other.

export function newNonce(): string {
  return randomBytes(16).toString('hex');
}

export function proof(key: string, side: 'runner' | 'hub', theirNonce: string, ownNonce: string): string {
  return createHmac('sha256', key).update(`${side}|${theirNonce}|${ownNonce}`).digest('hex');
}

export function proofMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}
