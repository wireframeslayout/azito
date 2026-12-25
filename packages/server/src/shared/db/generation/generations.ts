import fs from 'fs';
import path from 'path';

/**
 * The one place that says which database generation this build uses, and from which migration on a generation starts.
 *
 * A generation is a database file of its own: generation 1 is `data.db` (v0.13 and before), generation N is `data.gN.db`.
 * A newer build never writes to an older generation's file: it copies it and applies the migrations to the copy. Migrations
 * of later minor releases of the same generation are applied to the same file as before.
 */
export const CURRENT_GENERATION = 2;

/** The first migration version of each generation above 1. Generation 2 = a copy of generation 1 with migrations 090 and later. */
export const FIRST_MIGRATION_OF_GENERATION: Readonly<Record<number, number>> = { 2: 90 };

/**
 * What the current generation's migrations are allowed to change in data that was already there: `table` (rows may be added,
 * changed or removed) or `table.column`. The content check of a build fails on any other change. A migration that rewrites
 * existing data names it here; adding tables and columns needs no entry.
 */
export const REWRITTEN_BY_CURRENT_GENERATION: readonly string[] = [];

/** `dbPath` is generation 1's path (`DataPaths.db`). */
export function generationDbPath(dbPath: string, generation: number): string {
  if (generation === 1) return dbPath;
  const parsed = path.parse(dbPath);
  return path.join(parsed.dir, `${parsed.name}.g${generation}${parsed.ext}`);
}

/** The older generations whose file exists, oldest first. */
export function existingPreviousGenerations(dbPath: string): number[] {
  const older = Array.from({ length: CURRENT_GENERATION - 1 }, (_, i) => i + 1);
  return older.filter((generation) => fs.existsSync(generationDbPath(dbPath, generation)));
}

/** True when a database of any generation this build knows is there. */
export function anyGenerationExists(dbPath: string): boolean {
  return existingPreviousGenerations(dbPath).length > 0 || fs.existsSync(generationDbPath(dbPath, CURRENT_GENERATION));
}
