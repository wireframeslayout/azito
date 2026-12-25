import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readHubId } from './hubId';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-id-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('readHubId', () => {
  it('stays the same on the same machine', () => {
    expect(readHubId(dir, () => 'machine-a')).toBe(readHubId(dir, () => 'machine-a'));
  });

  it('is made anew, saying so, for a copy of the data on another machine', () => {
    const warn = vi.fn();
    const first = readHubId(dir, () => 'machine-a', warn);
    const copied = readHubId(dir, () => 'machine-b', warn);
    expect(copied).not.toBe(first);
    expect(warn).toHaveBeenCalledOnce();
    expect(readHubId(dir, () => 'machine-b', warn)).toBe(copied);
  });

  it('does not keep the machine\'s own identifier in the file', () => {
    readHubId(dir, () => 'machine-secret-id');
    expect(fs.readFileSync(path.join(dir, 'hub-id'), 'utf8')).not.toContain('machine-secret-id');
  });
});
