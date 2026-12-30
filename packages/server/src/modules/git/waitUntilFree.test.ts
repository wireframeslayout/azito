import { describe, expect, it } from 'vitest';
import { waitUntilFree } from './waitUntilFree';

/** A folder a process has open for the first `busy` renames. */
function folderHeld(busy: number) {
  const moves: Array<[string, string]> = [];
  let tries = 0;
  return {
    moves,
    rename: async (from: string, to: string) => {
      tries += 1;
      if (tries <= busy) throw new Error('EPERM');
      moves.push([from, to]);
    },
  };
}

describe('waitUntilFree', () => {
  const soon = { timeoutMs: 200, everyMs: 1 };

  it('waits for the process to let go, and leaves the folder where it was', async () => {
    const files = folderHeld(3);

    await expect(waitUntilFree(files, 'w', soon)).resolves.toBe(true);

    expect(files.moves).toEqual([['w', 'w.in-use-check'], ['w.in-use-check', 'w']]);
  });

  it('gives up on a folder that stays open, without having moved it', async () => {
    const files = folderHeld(Number.POSITIVE_INFINITY);

    await expect(waitUntilFree(files, 'w', { timeoutMs: 20, everyMs: 1 })).resolves.toBe(false);

    expect(files.moves).toEqual([]);
  });
});
