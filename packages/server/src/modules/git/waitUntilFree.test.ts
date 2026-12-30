import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalFileOps, localFileOpsHost } from '../../shared/fs/LocalFileOps';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { putBackAside, waitUntilFree } from './waitUntilFree';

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

describe('putBackAside', () => {
  const files = new LocalFileOps(localFileOpsHost(resolveCurrentHostEnv()));
  let root: string;
  beforeEach(() => { root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-aside-'))); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('brings back a folder left under the name of the check, with what is in it', async () => {
    fs.mkdirSync(path.join(root, 'w.in-use-check'));
    fs.writeFileSync(path.join(root, 'w.in-use-check', 'work.txt'), 'mine');

    await putBackAside(files, path.join(root, 'w'));

    expect(fs.readFileSync(path.join(root, 'w', 'work.txt'), 'utf8')).toBe('mine');
    expect(fs.readdirSync(root)).toEqual(['w']);
  });

  it('touches nothing where the folder is there, or neither is', async () => {
    await putBackAside(files, path.join(root, 'gone'));
    fs.mkdirSync(path.join(root, 'w'));
    fs.mkdirSync(path.join(root, 'w.in-use-check'));

    await putBackAside(files, path.join(root, 'w'));

    expect(fs.readdirSync(root).sort()).toEqual(['w', 'w.in-use-check']);
  });
});
