import fs from 'fs';
import { z } from 'zod';
import type { SqliteDatabase } from '../Database';

/** The size and time of a database file and its WAL: equal values mean the content was not touched, so it is not hashed again. */
const fileStampSchema = z.object({ size: z.number(), mtimeMs: z.number() });
const stampSchema = z.object({ db: fileStampSchema, wal: fileStampSchema.nullable() });
export type DatabaseStamp = z.infer<typeof stampSchema>;

const baselineSchema = z.object({ hash: z.string(), stamp: stampSchema });
/** What an older generation's file held when this one was made (or when the operator chose to keep this one). */
export type SourceBaseline = z.infer<typeof baselineSchema>;

const updateRunSchema = z.object({ fromVersion: z.string(), toVersion: z.string(), startedAt: z.string() });
/** The in-app update that brought this version in, as `update-state.json` names it. */
export type UpdateRunRef = z.infer<typeof updateRunSchema>;

export type ConfirmedBy = 'new-install' | 'update' | 'operator';

export interface GenerationRecord {
  generation: number;
  createdAt: string;
  /** Keyed by the older generation's number. */
  sources: Record<string, SourceBaseline>;
  updateRun: UpdateRunRef | null;
  confirmedAt: string | null;
  confirmedBy: ConfirmedBy | null;
}

export function stampOf(file: string): DatabaseStamp {
  const db = fs.statSync(file);
  const wal = fs.statSync(`${file}-wal`, { throwIfNoEntry: false });
  return {
    db: { size: db.size, mtimeMs: db.mtimeMs },
    // An absent and an empty WAL hold the same: opening a database creates an empty one.
    wal: wal && wal.size > 0 ? { size: wal.size, mtimeMs: wal.mtimeMs } : null,
  };
}

export function sameStamp(a: DatabaseStamp, b: DatabaseStamp): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const TABLE = '_generation';

/** Null when the database is not managed by generations (no record). */
export function readRecord(db: SqliteDatabase): GenerationRecord | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(TABLE)) return null;
  const row = db.prepare(`SELECT * FROM ${TABLE} WHERE id = 1`).get() as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    generation: row.generation as number,
    createdAt: row.created_at as string,
    sources: z.record(z.string(), baselineSchema).parse(JSON.parse(row.sources as string)),
    updateRun: row.update_run === null ? null : updateRunSchema.parse(JSON.parse(row.update_run as string)),
    confirmedAt: row.confirmed_at as string | null,
    confirmedBy: row.confirmed_by as ConfirmedBy | null,
  };
}

export function writeRecord(db: SqliteDatabase, record: GenerationRecord): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id INTEGER PRIMARY KEY CHECK (id = 1), generation INTEGER NOT NULL, created_at TEXT NOT NULL, sources TEXT NOT NULL,
    update_run TEXT, confirmed_at TEXT, confirmed_by TEXT
  )`);
  db.prepare(`INSERT OR REPLACE INTO ${TABLE} VALUES (1, ?, ?, ?, ?, ?, ?)`).run(
    record.generation, record.createdAt, JSON.stringify(record.sources),
    record.updateRun ? JSON.stringify(record.updateRun) : null, record.confirmedAt, record.confirmedBy,
  );
}

export function setUpdateRun(db: SqliteDatabase, run: UpdateRunRef): void {
  db.prepare(`UPDATE ${TABLE} SET update_run = ? WHERE id = 1 AND confirmed_at IS NULL`).run(JSON.stringify(run));
}

export function setSources(db: SqliteDatabase, sources: Record<string, SourceBaseline>): void {
  db.prepare(`UPDATE ${TABLE} SET sources = ? WHERE id = 1`).run(JSON.stringify(sources));
}

/** The first confirmation stands. */
export function confirmRecord(db: SqliteDatabase, by: ConfirmedBy): void {
  db.prepare(`UPDATE ${TABLE} SET confirmed_at = ?, confirmed_by = ? WHERE id = 1 AND confirmed_at IS NULL`).run(new Date().toISOString(), by);
}
