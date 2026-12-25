const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [['second', 60], ['minute', 60], ['hour', 24], ['day', 30], ['month', 12]];

/** "3 minutes ago", short. `value` is what the hub stores: UTC as `YYYY-MM-DD HH:MM:SS`. */
export function relativeTime(value: string, language: string, now: number = Date.now()): string {
  let amount = (new Date(`${value.replace(' ', 'T')}Z`).getTime() - now) / 1000;
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
  for (const [unit, size] of STEPS) {
    if (Math.abs(amount) < size) return format.format(Math.round(amount), unit);
    amount /= size;
  }
  return format.format(Math.round(amount), 'year');
}
