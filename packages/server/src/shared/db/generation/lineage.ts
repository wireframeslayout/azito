import type { SqliteDatabase } from '../Database';

/**
 * Ties every row of an old place to the row of the new one that holds it, column by column. Counting rows or comparing bodies
 * alone would pass a migration that filed one task's content under another.
 */

/** A column of the old place and the column of the new one that must hold the same value. */
export interface ColumnPair {
  from: string;
  to: string;
}

export interface LineageSide {
  /** The table, with any joins the columns need (`runs JOIN execution_log ON ...`). */
  table: string;
  /** What names the source row. It must give the same value on both sides. */
  key: string;
  where?: string;
}

export interface LineageRule {
  name: string;
  /** The migration that moves the rows: the rule holds right after it, not once the database has been used. */
  migration: number;
  from: LineageSide;
  to: LineageSide;
  /** Which request the row belongs to. */
  owner: ColumnPair;
  content: readonly ColumnPair[];
  time: readonly ColumnPair[];
}

export type LineageProblem = 'missing' | 'duplicate' | 'extra' | 'owner' | 'content' | 'time';

/** Names the row and the columns, never the values: a report may be read by someone who must not see the data. */
export interface LineageFinding {
  rule: string;
  problem: LineageProblem;
  key: string;
  column?: ColumnPair;
}

type Row = unknown[];

function columnsOfRule(rule: LineageRule): Array<{ role: 'owner' | 'content' | 'time'; pair: ColumnPair }> {
  return [
    { role: 'owner', pair: rule.owner },
    ...rule.content.map((pair) => ({ role: 'content' as const, pair })),
    ...rule.time.map((pair) => ({ role: 'time' as const, pair })),
  ];
}

/** Rows of one side, grouped by key: `[key, ...columns]`. */
function readSide(db: SqliteDatabase, side: LineageSide, columns: string[]): Map<string, Row[]> {
  const where = side.where ? ` WHERE ${side.where}` : '';
  const statement = db.prepare(`SELECT ${[side.key, ...columns].join(', ')} FROM ${side.table}${where}`);
  const rows = new Map<string, Row[]>();
  for (const [key, ...values] of statement.safeIntegers(true).raw(true).iterate() as IterableIterator<Row>) {
    const name = String(key);
    const held = rows.get(name);
    if (held) held.push(values);
    else rows.set(name, [values]);
  }
  return rows;
}

/** Same type and same bytes: 1 and '1' are not the same value. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Buffer.isBuffer(a)) return Buffer.isBuffer(b) && a.equals(b);
  return Object.is(a, b);
}

export function compareLineage(db: SqliteDatabase, rule: LineageRule): LineageFinding[] {
  const columns = columnsOfRule(rule);
  const source = readSide(db, rule.from, columns.map((c) => c.pair.from));
  const destination = readSide(db, rule.to, columns.map((c) => c.pair.to));
  const findings: LineageFinding[] = [];
  const report = (problem: LineageProblem, key: string, column?: ColumnPair): void => {
    findings.push({ rule: rule.name, problem, key, ...(column ? { column } : {}) });
  };

  for (const [key, rows] of source) {
    const held = destination.get(key);
    if (!held) report('missing', key);
    else if (held.length !== 1 || rows.length !== 1) report('duplicate', key);
    else columns.forEach((c, i) => {
      if (!sameValue(rows[0][i], held[0][i])) report(c.role, key, c.pair);
    });
  }
  for (const key of destination.keys()) {
    if (!source.has(key)) report('extra', key);
  }
  return findings;
}

const SHOWN_FINDINGS = 5;

export function describeFindings(rule: LineageRule, findings: readonly LineageFinding[]): string {
  const shown = findings.slice(0, SHOWN_FINDINGS).map((f) => {
    const column = f.column ? ` (${rule.from.table}.${f.column.from} -> ${rule.to.table}.${f.column.to})` : '';
    return `${f.problem} at row ${f.key}${column}`;
  });
  return `${rule.name}: ${findings.length} row value(s) not where they belong, for example ${shown.join('; ')}`;
}

/** Fails at the first rule that finds anything. */
export function assertLineage(db: SqliteDatabase, rules: readonly LineageRule[]): void {
  for (const rule of rules) {
    const findings = compareLineage(db, rule);
    if (findings.length > 0) throw new Error(describeFindings(rule, findings));
  }
}
