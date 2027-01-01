/** A time as the clock of `timeZone` shows it (the viewer's own where none is given). */
export function formatRunTime(iso: string, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, {
    month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone && { timeZone }),
  }).format(new Date(iso));
}

/** The next run as the schedule's zone shows it, with the viewer's own time too where their clock shows another. */
export function nextRunTimes(iso: string, language: string, timeZone: string): { time: string; own: string | null } {
  const time = formatRunTime(iso, language, timeZone);
  const own = formatRunTime(iso, language);
  return { time, own: own === time ? null : own };
}
