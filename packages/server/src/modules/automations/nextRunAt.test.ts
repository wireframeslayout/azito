import { describe, expect, it } from 'vitest';
import { isTimeZone, nextRunAt, type Schedule } from './nextRunAt';

const next = (schedule: Partial<Schedule>, after: string): string => nextRunAt(
  { days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo', ...schedule }, new Date(after),
).toISOString();

describe('nextRunAt', () => {
  it('gives the next time of the day in the zone, and never the one that is now', () => {
    expect(next({}, '2026-01-01T23:59:00Z')).toBe('2026-01-02T00:00:00.000Z');
    expect(next({}, '2026-01-02T00:00:00Z')).toBe('2026-01-03T00:00:00.000Z');
    expect(next({ times: ['09:00', '18:30'] }, '2026-01-02T00:00:00Z')).toBe('2026-01-02T09:30:00.000Z');
  });

  it('keeps to the weekdays and the days chosen, as the zone counts them', () => {
    // 2026-01-02 is a Friday.
    expect(next({ days: 'weekdays' }, '2026-01-02T00:00:00Z')).toBe('2026-01-05T00:00:00.000Z');
    expect(next({ days: [0] }, '2026-01-02T00:00:00Z')).toBe('2026-01-04T00:00:00.000Z');
    expect(next({ days: [5] }, '2026-01-02T00:00:00Z')).toBe('2026-01-09T00:00:00.000Z');
    // 00:30 on Saturday in Tokyo is still Friday in UTC.
    expect(next({ days: [6], times: ['00:30'] }, '2026-01-02T00:00:00Z')).toBe('2026-01-02T15:30:00.000Z');
  });

  it('takes a time the clock skips as the moment it goes forward', () => {
    const schedule = { timeZone: 'America/New_York', times: ['02:30'] };
    expect(next(schedule, '2026-03-07T12:00:00Z')).toBe('2026-03-08T07:00:00.000Z');
    expect(next(schedule, '2026-03-08T07:00:00Z')).toBe('2026-03-09T06:30:00.000Z');
  });

  it('takes a time there is twice the first time only', () => {
    const schedule = { timeZone: 'America/New_York', times: ['01:30'] };
    expect(next(schedule, '2026-10-31T12:00:00Z')).toBe('2026-11-01T05:30:00.000Z');
    expect(next(schedule, '2026-11-01T05:30:00Z')).toBe('2026-11-02T06:30:00.000Z');
    // Between the two 01:30.
    expect(next(schedule, '2026-11-01T06:00:00Z')).toBe('2026-11-02T06:30:00.000Z');
  });

  it('holds in a zone of the southern half and with a half-hour change', () => {
    // Lord Howe goes from 02:00 to 02:30.
    expect(next({ timeZone: 'Australia/Lord_Howe', times: ['02:15'] }, '2026-10-03T00:00:00Z')).toBe('2026-10-03T15:30:00.000Z');
  });
});

describe('isTimeZone', () => {
  it('knows zones by name, and takes no offset for one', () => {
    expect(isTimeZone('Asia/Tokyo')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('Asia/Nowhere')).toBe(false);
    expect(isTimeZone('+09:00')).toBe(false);
  });
});
