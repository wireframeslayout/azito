import { describe, expect, it } from 'vitest';
import { looksLikeSecret } from './secretScan';

describe('looksLikeSecret', () => {
  it.each([
    'AZITO_UI_TOKEN=abcdef1234',
    'password: hunter2',
    'Authorization: Bearer abc.def',
    `key is ghp_${'a'.repeat(36)}`,
    `value ${'a1'.repeat(32)}`,
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    `TOKEN=${'0123456789abcdef0123456789abcdef01234567'}`,
  ])('refuses %s', (text) => {
    expect(looksLikeSecret(text)).toBe(true);
  });

  it.each(['ハブは :3001 で動く', 'fixed in 0123456789abcdef0123456789abcdef01234567', 'run `npm run dev`'])('accepts %s', (text) => {
    expect(looksLikeSecret(text)).toBe(false);
  });
});
