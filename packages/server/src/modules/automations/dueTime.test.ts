import { describe, expect, it } from 'vitest';
import { dueTime } from './dueTime';
import type { Schedule } from './nextRunAt';

const tokyo: Schedule = { days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo' };
const at = (iso: string) => new Date(iso);
const found = (schedule: Schedule, waitingFor: string, now: string) => {
  const due = dueTime(schedule, at(waitingFor), at(now));
  return due && [due.nextAt.toISOString(), due.due && [due.due.at.toISOString(), due.due.missed]];
};

describe('dueTime', () => {
  it('asks nothing before the time waited for', () => {
    expect(found(tokyo, '2026-01-02T00:00:00Z', '2026-01-01T23:59:00Z')).toBeNull();
  });

  it('takes the time waited for once it has come, and waits for the next', () => {
    expect(found(tokyo, '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z'))
      .toEqual(['2026-01-03T00:00:00.000Z', ['2026-01-02T00:00:00.000Z', false]]);
  });

  it('takes the newest of the times that passed while the hub was away', () => {
    expect(found(tokyo, '2026-01-02T00:00:00Z', '2026-01-05T01:00:00Z'))
      .toEqual(['2026-01-06T00:00:00.000Z', ['2026-01-05T00:00:00.000Z', false]]);
  });

  it('runs a time a day old, and nothing older', () => {
    const weekly: Schedule = { ...tokyo, days: [4] };
    expect(found(weekly, '2026-01-08T00:00:00Z', '2026-01-09T00:00:00Z'))
      .toEqual(['2026-01-15T00:00:00.000Z', ['2026-01-08T00:00:00.000Z', false]]);
    expect(found(weekly, '2026-01-08T00:00:00Z', '2026-01-09T00:00:00.001Z'))
      .toEqual(['2026-01-15T00:00:00.000Z', ['2026-01-08T00:00:00.000Z', true]]);
  });

  it('makes the time waited for again after the clock was set back', () => {
    expect(found(tokyo, '2027-01-03T00:00:00Z', '2026-01-01T23:00:00Z')).toEqual(['2026-01-02T00:00:00.000Z', null]);
  });

  it('takes a time a clock change leaves out once, at the next time there is', () => {
    const newYork: Schedule = { days: 'daily', times: ['02:00', '02:30'], timeZone: 'America/New_York' };
    expect(found(newYork, '2026-03-08T07:00:00Z', '2026-03-08T07:00:00Z'))
      .toEqual(['2026-03-09T06:00:00.000Z', ['2026-03-08T07:00:00.000Z', false]]);
  });

  it('takes a time there is twice the first time only', () => {
    const newYork: Schedule = { days: 'daily', times: ['01:30'], timeZone: 'America/New_York' };
    expect(found(newYork, '2026-11-01T05:30:00Z', '2026-11-01T05:30:00Z'))
      .toEqual(['2026-11-02T06:30:00.000Z', ['2026-11-01T05:30:00.000Z', false]]);
    expect(found(newYork, '2026-11-02T06:30:00Z', '2026-11-01T06:30:00Z')).toBeNull();
  });
});
