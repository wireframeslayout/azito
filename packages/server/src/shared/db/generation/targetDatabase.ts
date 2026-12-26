import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { generationDbPath } from './generations';

/** The file in a version's folder that names the database generation it uses; versions before it use generation 1. */
export const GENERATION_MARKER = 'db-generation';

export function generationOfInstalled(versionDir: string): number {
  const marker = path.join(versionDir, GENERATION_MARKER);
  if (!fs.existsSync(marker)) return 1;
  const generation = Number(fs.readFileSync(marker, 'utf-8').trim());
  if (!Number.isInteger(generation) || generation < 1) throw new Error(`${marker} does not hold a generation number`);
  return generation;
}

/**
 * Why the version in `versionDir` cannot be gone back to as far as its database goes, or null. A version without its
 * database would start with an empty one. `read` opens it, which only works while no hub holds it.
 */
export function targetDatabaseProblem(dbPath: string, versionDir: string, read: boolean): string | null {
  const file = generationDbPath(dbPath, generationOfInstalled(versionDir));
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
    return `that version uses ${file}, which ${fs.existsSync(file) ? 'is empty' : 'does not exist'}: it would start with no data`;
  }
  if (!read) return null;
  try {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      db.prepare('SELECT COUNT(*) FROM _migrations').get();
    } finally {
      db.close();
    }
    return null;
  } catch (err) {
    return `${file} cannot be read (${(err as Error).message})`;
  }
}
