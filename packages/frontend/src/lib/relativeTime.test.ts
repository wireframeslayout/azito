import { expect, it } from 'vitest';
import { relativeTime } from './relativeTime';

it('reads a time the hub stores as UTC', () => {
  const now = Date.parse('2026-01-01T12:00:00Z');
  expect(relativeTime('2026-01-01 11:57:00', 'en', now)).toMatch(/3 min/);
  expect(relativeTime('2025-12-31 12:00:00', 'en', now)).toBe('yesterday');
});
