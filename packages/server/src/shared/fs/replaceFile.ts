import fs from 'node:fs';

/** Windows reports these while something (a virus scanner, the search indexer) still has the new or the old file open. */
const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
const ATTEMPTS = 20;
const WAIT_MS = 50;

const sleep = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/** Renames over the target; a momentary hold is waited out, synchronously so that no other step of a change comes in between. */
export function replaceFile(from: string, to: string, rename: typeof fs.renameSync = fs.renameSync, wait = sleep): void {
  for (let attempt = 1; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!TRANSIENT.has(code) || attempt >= ATTEMPTS) throw err;
      wait(WAIT_MS);
    }
  }
}
