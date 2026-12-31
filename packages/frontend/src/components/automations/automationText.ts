/** A time as the clock of `timeZone` shows it (the viewer's own where none is given). */
export function formatRunTime(iso: string, language: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(language, {
    month: 'short', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone && { timeZone }),
  }).format(new Date(iso));
}
