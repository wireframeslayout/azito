import type { SqliteDatabase } from '../Database';
import { columnsOf, listTables, quoteIdentifier } from './contentHash';

/** How much a database holds and how recently it was written: what an operator needs to choose between two. */
export interface DatabaseSummary {
  counts: Record<string, number>;
  lastWrittenAt: string | null;
}

const COUNTED = ['projects', 'tasks', 'windows', 'execution_log'];
const TIMESTAMPS: ReadonlyArray<readonly [string, string]> = [['tasks', 'updated_at'], ['execution_log', 'created_at'], ['projects', 'updated_at']];

export function summarize(db: SqliteDatabase): DatabaseSummary {
  const tables = new Set(listTables(db));
  const counts: Record<string, number> = {};
  for (const table of COUNTED.filter((t) => tables.has(t))) {
    counts[table] = (db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdentifier(table)}`).get() as { n: number }).n;
  }
  const times = TIMESTAMPS.filter(([table, column]) => tables.has(table) && columnsOf(db, table).includes(column))
    .map(([table, column]) => (db.prepare(`SELECT MAX(${quoteIdentifier(column)}) AS at FROM ${quoteIdentifier(table)}`).get() as { at: string | null }).at)
    .filter((at): at is string => at !== null);
  return { counts, lastWrittenAt: times.sort().at(-1) ?? null };
}

export function describeSummary(summary: DatabaseSummary): string {
  const counts = Object.entries(summary.counts).map(([table, n]) => `${table} ${n}`).join(', ');
  return `last written ${summary.lastWrittenAt ?? 'never'} (UTC); ${counts || 'no data'}`;
}
