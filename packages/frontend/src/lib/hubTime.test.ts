import { afterEach, describe, expect, it, vi } from 'vitest';
import { hubTime } from './hubTime';

afterEach(() => { vi.unstubAllEnvs(); });

describe('a time the hub tells', () => {
  it('is UTC where it says no offset, whatever the zone of the screen', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo');
    expect(Date.parse(hubTime('2026-01-01 09:30:00'))).toBe(Date.UTC(2026, 0, 1, 9, 30));
    expect(Date.parse(hubTime('2026-01-01T09:30:00.500'))).toBe(Date.UTC(2026, 0, 1, 9, 30, 0, 500));
  });

  it('is left as it is where it says one', () => {
    for (const value of ['2026-01-01T09:30:00Z', '2026-01-01T09:30:00.123Z', '2026-01-01T09:30:00+09:00', '2026-01-01T09:30:00-0430']) {
      expect(hubTime(value)).toBe(value);
    }
  });
});
