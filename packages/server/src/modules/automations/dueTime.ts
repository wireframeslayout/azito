import { nextRunAt, type Schedule } from './nextRunAt';

/** A time further back than this is not made up for. */
export const MISSED_AFTER_MS = 24 * 60 * 60 * 1000;

export interface DueTime {
  /** When the automation is to be looked at next. */
  nextAt: Date;
  /** The one time to record now: the newest that has passed, or, when none is recent enough to run, the one waited for. */
  due: { at: Date; missed: boolean } | null;
}

/**
 * What the clock asks of a schedule waiting for `waitingFor`, or null when there is nothing to write. A time waited for
 * that is farther off than the schedule's next one (a clock that was set back) is made again from the clock.
 */
export function dueTime(schedule: Schedule, waitingFor: Date, now: Date): DueTime | null {
  const nextAt = nextRunAt(schedule, now);
  if (waitingFor > now) return waitingFor.getTime() === nextAt.getTime() ? null : { nextAt, due: null };

  let newest: Date | null = null;
  const from = new Date(Math.max(waitingFor.getTime(), now.getTime() - MISSED_AFTER_MS) - 1);
  for (let time = nextRunAt(schedule, from); time <= now; time = nextRunAt(schedule, time)) newest = time;
  return { nextAt, due: newest ? { at: newest, missed: false } : { at: waitingFor, missed: true } };
}
