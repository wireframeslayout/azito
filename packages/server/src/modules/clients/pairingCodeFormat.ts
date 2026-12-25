import crypto from 'crypto';

// 30 symbols: digits and capitals without the ones a person misreads or mistypes (0/O, 1/I/L) and without U.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
// 30^8 ≈ 6.6e11 (39 bits): short enough to type on a phone; with at most 20 wrong entries per code (PairingService) the chance of
// guessing one is about 3e-11.
const LENGTH = 8;

/** Without the separator: what is hashed. */
export function generatePairingCode(): string {
  return Array.from({ length: LENGTH }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
}

/** `ABCD-EFGH`, as shown to the person. */
export function formatPairingCode(code: string): string {
  return `${code.slice(0, LENGTH / 2)}-${code.slice(LENGTH / 2)}`;
}

/** What a person typed or a URL carried, reduced to the hashed form. */
export function normalizePairingCode(input: string): string {
  // NFKC: a Japanese input method types full-width letters and digits. Whatever separates them is dropped.
  return input.normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '');
}

export function hashPairingCode(code: string): Buffer {
  return crypto.createHash('sha256').update(code, 'utf8').digest();
}
