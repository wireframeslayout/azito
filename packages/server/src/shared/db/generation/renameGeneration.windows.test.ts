import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renameWithRetry } from './build';
import { DatabaseInUseError, LockHolder } from './lockHolder';

// Real Windows file sharing: what a scanner or another process holding a file does to the rename and to the hold.
describe.runIf(process.platform === 'win32')('generation files on Windows', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-generation-win-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  /**
   * Another process that has `file` open sharing read only (as a scanner does), until released. It is proved to hold: a
   * rename that succeeds here would make every expectation below meaningless. (Node's own `open` shares delete, so this
   * cannot be done from the test process.)
   */
  async function holdWithoutSharing(file: string): Promise<() => Promise<void>> {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$stream = [IO.File]::Open('${file}', 'Open', 'Read', 'Read')`,
      "[Console]::Out.WriteLine('ready'); [Console]::Out.Flush()",
      '$null = [Console]::In.ReadLine()',
      '$stream.Close()',
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['pipe', 'pipe', 'inherit'] });
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve());
      void exited.then(() => reject(new Error('the holding process ended before it held the file')));
    });
    expect(() => fs.renameSync(file, `${file}.probe`)).toThrow();
    return () => {
      child.stdin.end('release\n');
      return exited;
    };
  }

  it('retries the rename while the new file is held for a moment', async () => {
    const from = path.join(dir, 'data.g2.db.tmp-1');
    fs.writeFileSync(from, 'x');
    const release = await holdWithoutSharing(from);
    let attempts = 0;
    let released: Promise<void> | undefined;
    await renameWithRetry(from, path.join(dir, 'data.g2.db'), (source, target) => {
      // Let go after the rename has failed a few times.
      if (++attempts === 3) released = release();
      fs.renameSync(source, target);
    });
    await released;
    expect(attempts).toBeGreaterThan(3 - 1);
    expect(fs.readFileSync(path.join(dir, 'data.g2.db'), 'utf-8')).toBe('x');
  }, 30_000);

  it('gives up with the reason and keeps the file when it stays held', async () => {
    const from = path.join(dir, 'data.g2.db.tmp-1');
    fs.writeFileSync(from, 'x');
    const release = await holdWithoutSharing(from);
    await expect(renameWithRetry(from, path.join(dir, 'data.g2.db'))).rejects.toMatchObject({ code: expect.stringMatching(/EPERM|EACCES|EBUSY/) });
    expect(fs.existsSync(from)).toBe(true);
    await release();
  }, 30_000);

  it('cannot rename a database SQLite still has open, and can once it is closed', async () => {
    const from = path.join(dir, 'data.g2.db.tmp-1');
    const open = new Database(from);
    open.exec('CREATE TABLE t (x)');
    await expect(renameWithRetry(from, path.join(dir, 'data.g2.db'))).rejects.toMatchObject({ code: expect.stringMatching(/EPERM|EACCES|EBUSY/) });
    open.close();
    await renameWithRetry(from, path.join(dir, 'data.g2.db'));
    expect(fs.existsSync(path.join(dir, 'data.g2.db'))).toBe(true);
  }, 30_000);

  it('holds a WAL database against another connection and releases it on close', async () => {
    const file = path.join(dir, 'data.db');
    const setup = new Database(file);
    setup.pragma('journal_mode = WAL');
    setup.exec('CREATE TABLE t (x)');
    setup.close();
    const holder = new LockHolder();
    const other = new LockHolder();
    const held = await holder.hold(file, 100);
    await expect(other.hold(file, 100)).rejects.toThrow(DatabaseInUseError);
    await held.close();
    await other.hold(file, 100);
    await other.stop();
    await holder.stop();
  });
});
