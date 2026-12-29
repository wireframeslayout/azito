import { claudeReader } from './claudeEvents';
import type { HarnessReader } from './HarnessEvents';

const READERS: ReadonlyMap<string, HarnessReader> = new Map([['claude', claudeReader]]);

export function harnessReader(harness: string): HarnessReader {
  const reader = READERS.get(harness);
  if (!reader) throw new Error(`This version cannot read the lines of the harness "${harness}"`);
  return reader;
}
