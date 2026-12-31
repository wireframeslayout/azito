// When a schedule comes next, in its time zone. A local time that a clock change leaves out is the next one there is
// (the moment of the change); one there is twice is the first.

export interface Schedule {
  days: 'daily' | 'weekdays' | number[];
  times: string[];
  timeZone: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** Farther from a local time than any offset or clock change reaches. */
const AROUND_MS = 36 * 60 * 60 * 1000;

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
}

/** A zone by its name; an offset (`+09:00`) is none, though `Intl` takes it. */
export function isTimeZone(name: string): boolean {
  if (/^[+-]/.test(name)) return false;
  try {
    formatterOf(name);
    return true;
  } catch {
    return false;
  }
}

/** What the clock of the zone shows at `instant`, written as if it were UTC. */
function localAt(format: Intl.DateTimeFormat, instant: number): number {
  const parts = Object.fromEntries(format.formatToParts(instant).map((part) => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

/** The instant the clock of the zone shows `local` (written as if it were UTC, on a whole minute). */
function instantOf(format: Intl.DateTimeFormat, local: number): number {
  const offsetAt = (instant: number) => localAt(format, instant) - instant;
  const offsets = [offsetAt(local - AROUND_MS), offsetAt(local + AROUND_MS)];
  const shown = offsets.map((offset) => local - offset).filter((instant) => localAt(format, instant) === local);
  if (shown.length > 0) return Math.min(...shown);
  // Left out by the clock going forward: the first minute that shows a later time.
  let before = local - Math.max(...offsets);
  let after = local - Math.min(...offsets);
  while (after - before > MINUTE_MS) {
    const middle = before + Math.floor((after - before) / (2 * MINUTE_MS)) * MINUTE_MS;
    if (localAt(format, middle) > local) after = middle;
    else before = middle;
  }
  return after;
}

function runsOn(days: Schedule['days'], weekday: number): boolean {
  if (days === 'daily') return true;
  return days === 'weekdays' ? weekday >= 1 && weekday <= 5 : days.includes(weekday);
}

/** The first time of the schedule after `after`. `times` are `HH:MM`, and neither they nor the days may be empty. */
export function nextRunAt({ days, times, timeZone }: Schedule, after: Date): Date {
  const format = formatterOf(timeZone);
  const today = Math.floor(localAt(format, Math.floor(after.getTime() / 1000) * 1000) / DAY_MS) * DAY_MS;
  // From the day before, whose time may have been moved past midnight by a change, to a week and a day ahead.
  const found = Array.from({ length: 10 }, (_, index) => today + (index - 1) * DAY_MS)
    .filter((day) => runsOn(days, new Date(day).getUTCDay()))
    .flatMap((day) => times.map((time) => {
      const [hour, minute] = time.split(':').map(Number);
      return instantOf(format, day + (hour * 60 + minute) * MINUTE_MS);
    }))
    .filter((instant) => instant > after.getTime());
  if (found.length === 0) throw new Error('The schedule has no day or no time');
  return new Date(Math.min(...found));
}
