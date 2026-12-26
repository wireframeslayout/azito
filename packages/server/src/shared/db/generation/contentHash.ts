import { createHash, type Hash } from 'crypto';
import type { SqliteDatabase } from '../Database';

/**
 * The normal form a database's content is compared in. It is read through SQLite, so what is still in the WAL is included.
 *
 * - Every table of `sqlite_master`, including `_migrations` and `sqlite_sequence` (the id high-water marks); the other
 *   `sqlite_*` tables are SQLite's own statistics and are left out. Tables are taken in name order.
 * - A table is its name, its column names (in the order asked for) and the multiset of its rows: each row is hashed and the
 *   row hashes are sorted, so physical order, rowid and collation do not matter.
 * - A value is its type tag and its bytes: NULL `N`, integer `I` + decimal (read as 64-bit), real `F` + IEEE-754 big endian,
 *   text `T` + length + UTF-8, blob `B` + length + bytes. Indexes, triggers and views are not content.
 */
export interface TableDigest {
  columns: string[];
  rows: number;
  hash: string;
}

export type ContentDigest = Map<string, TableDigest>;

export function listTables(db: SqliteDatabase): string[] {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND (name NOT LIKE 'sqlite\\_%' ESCAPE '\\' OR name = 'sqlite_sequence')").all();
  return (rows as Array<{ name: string }>).map((r) => r.name).sort();
}

export function columnsOf(db: SqliteDatabase, table: string): string[] {
  return (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map((r) => r.name);
}

export function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function updateValue(hash: Hash, value: unknown): void {
  if (value === null) {
    hash.update('N;');
  } else if (typeof value === 'bigint') {
    hash.update(`I${value};`);
  } else if (typeof value === 'number') {
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleBE(value);
    hash.update('F').update(bytes);
  } else if (typeof value === 'string') {
    hash.update(`T${Buffer.byteLength(value)}:`).update(value);
  } else {
    const bytes = value as Buffer;
    hash.update(`B${bytes.length}:`).update(bytes);
  }
}

export function digestTable(db: SqliteDatabase, table: string, columns: string[]): TableDigest {
  const statement = db.prepare(`SELECT ${columns.map(quoteIdentifier).join(', ')} FROM ${quoteIdentifier(table)}`);
  const rowHashes: string[] = [];
  for (const row of statement.safeIntegers(true).raw(true).iterate() as IterableIterator<unknown[]>) {
    const hash = createHash('sha256');
    for (const value of row) updateValue(hash, value);
    rowHashes.push(hash.digest('hex'));
  }
  const total = createHash('sha256').update(JSON.stringify([table, columns]));
  for (const rowHash of rowHashes.sort()) total.update(rowHash);
  return { columns, rows: rowHashes.length, hash: total.digest('hex') };
}

export function digestContent(db: SqliteDatabase): ContentDigest {
  return new Map(listTables(db).map((table) => [table, digestTable(db, table, columnsOf(db, table))]));
}

/** One hash of the whole content. */
export function hashContent(db: SqliteDatabase): string {
  const total = createHash('sha256');
  for (const [table, digest] of digestContent(db)) total.update(JSON.stringify([table, digest.hash]));
  return total.digest('hex');
}
