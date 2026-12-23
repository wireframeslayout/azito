import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { overwriteInPlace, type InPlaceIo } from './overwriteInPlace';

const OLD = 'the old content';
const NEW = 'what was sent, which is longer than the old content';
const noSpace = (): Error => Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });

let dir: string;
let target: string;
let source: string;
let backup: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'azito-overwrite-'));
  [target, source, backup] = ['target', 'source', 'backup'].map((name) => path.join(dir, name));
  writeFileSync(target, OLD);
  writeFileSync(source, NEW);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const io = (overrides: Partial<InPlaceIo>): InPlaceIo => ({
  reserve: async () => {},
  copy: async (handle, from) => { await handle.write(readFileSync(from), 0, undefined, 0); },
  ...overrides,
});

describe('overwriteInPlace', () => {
  it.each([NEW, 'short'])('replaces the content of the same file and leaves no backup: %s', async (content) => {
    writeFileSync(source, content);
    const inode = statSync(target).ino;
    await overwriteInPlace(target, source, backup);
    expect(readFileSync(target, 'utf8')).toBe(content);
    expect(statSync(target).ino).toBe(inode);
    expect(readdirSync(dir).sort()).toEqual(['source', 'target']);
  });

  it('fails with the file untouched when there is no room for the new size', async () => {
    let copied = 0;
    const full = io({ reserve: async (handle, from) => { await handle.write(Buffer.alloc(8), 0, 8, from); throw noSpace(); }, copy: async () => { copied++; } });
    await expect(overwriteInPlace(target, source, backup, full)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(readFileSync(target, 'utf8')).toBe(OLD);
    expect(copied).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(['source', 'target']);
  });

  it('puts the old content back when writing stops in the middle', async () => {
    let calls = 0;
    const flaky = io({
      copy: async (handle, from) => {
        if (++calls === 1) { await handle.write(Buffer.from('half'), 0, 4, 0); throw noSpace(); }
        await handle.write(readFileSync(from), 0, undefined, 0);
      },
    });
    await expect(overwriteInPlace(target, source, backup, flaky)).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(readFileSync(target, 'utf8')).toBe(OLD);
    expect(readdirSync(dir).sort()).toEqual(['source', 'target']);
  });

  it('keeps both copies and says where they are when the old content cannot be put back', async () => {
    const broken = io({ copy: async (handle) => { await handle.write(Buffer.from('half'), 0, 4, 0); throw noSpace(); } });
    await expect(overwriteInPlace(target, source, backup, broken)).rejects.toMatchObject({
      code: 'RESTORE_FAILED', details: { backupPath: backup, stagedPath: source }, message: expect.stringContaining(backup),
    });
    expect(readFileSync(backup, 'utf8')).toBe(OLD);
    expect(readFileSync(source, 'utf8')).toBe(NEW);
  });

  it('touches nothing when the backup cannot be made', async () => {
    writeFileSync(backup, 'someone’s');
    await expect(overwriteInPlace(target, source, backup)).rejects.toMatchObject({ code: 'EEXIST' });
    expect([readFileSync(target, 'utf8'), readFileSync(backup, 'utf8')]).toEqual([OLD, 'someone’s']);
  });
});
