import fs from 'fs';
import { CURRENT_GENERATION, existingPreviousGenerations, generationDbPath } from './generations';

/**
 * For a command that only reads and must not build: the current generation's file (which may not exist yet, on a new
 * machine), or null when only an older one exists. An older file is never opened by it: opening would migrate it.
 */
export function currentDatabasePath(dbPath: string): string | null {
  const current = generationDbPath(dbPath, CURRENT_GENERATION);
  if (fs.existsSync(current) || existingPreviousGenerations(dbPath).length === 0) return current;
  return null;
}
