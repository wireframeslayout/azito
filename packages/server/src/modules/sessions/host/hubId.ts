import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

/**
 * The ID of this hub installation: conversation numbers are only unique within one database, so an agent keeps each hub's
 * runner files apart by it. Made once, beside the database.
 */
export function readHubId(dataDir: string): string {
  const file = path.join(dataDir, 'hub-id');
  try {
    fs.writeFileSync(file, randomUUID(), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  return fs.readFileSync(file, 'utf8').trim();
}
