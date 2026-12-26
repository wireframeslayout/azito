import { describe, expect, it } from 'vitest';
import { clockShift, readBootClock } from './bootClock';

describe('the clock a start time was read by', () => {
  it('shifts by what the clock was corrected since, on the same start of the machine only', () => {
    const then = { bootId: 'a', bootMs: 1_000_000 };
    expect(clockShift(then, { bootId: 'a', bootMs: 1_003_000 })).toBe(3000);
    expect(clockShift(then, { bootId: 'b', bootMs: 1_003_000 })).toBeNull();
    expect(clockShift(null, then)).toBe(0);
    expect(clockShift(undefined, then)).toBe(0);
    expect(clockShift(then, null)).toBe(0);
  });

  it('is read on Linux only: elsewhere a start time does not move', () => {
    expect(readBootClock('darwin')).toBeNull();
    expect(readBootClock('win32')).toBeNull();
  });

  it.runIf(process.platform === 'linux')('is before now', () => {
    const clock = readBootClock('linux')!;
    expect(clock.bootId).toMatch(/^[0-9a-f-]{36}$/);
    expect(clock.bootMs).toBeLessThan(Date.now());
  });
});
