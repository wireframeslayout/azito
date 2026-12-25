import fs from 'fs';
import { parseObject } from './ndjson';

export type LedgerPhase = 'none' | 'accepted' | 'delivered';

/**
 * The command IDs a runner has taken, one line per step. `accepted` is on disk BEFORE the command is written to `claude`
 * and `delivered` after: an ID with only the first may or may not have reached `claude`, and is never written again.
 */
export function readLedger(file: string): Map<string, LedgerPhase> {
  const phases = new Map<string, LedgerPhase>();
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  for (const line of text.split('\n')) {
    const entry = parseObject(line);
    if (!entry || typeof entry.id !== 'string') continue; // a line cut short by a crash never says more than the one before it
    if (entry.phase === 'delivered') phases.set(entry.id, 'delivered');
    else if (entry.phase === 'accepted' && !phases.has(entry.id)) phases.set(entry.id, 'accepted');
  }
  return phases;
}
