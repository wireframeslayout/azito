/** The hub's times that say no offset are UTC (SQLite's `datetime('now')`); one that says its own is read by it. */
export function hubTime(value: string): string {
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(' ', 'T')}Z`;
}
