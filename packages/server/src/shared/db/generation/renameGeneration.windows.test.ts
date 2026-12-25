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

  /** Opens `file` without sharing delete, for `ms`. */
  async function holdWithoutSharing(file: string, ms: number): Promise<Promise<void>> {
    const script = `$s=[IO.File]::Open('${file}','Open','Read','Read'); Write-Output ready; Start-Sleep -Milliseconds ${ms}; $s.Close()`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()));
    return exited;
  }

  it('retries the rename while the new file is held for a moment', async () => {
    const from = path.join(dir, 'data.g2.db.tmp-1');
    fs.writeFileSync(from, 'x');
    const released = await holdWithoutSharing(from, 1000);
    await renameWithRetry(from, path.join(dir, 'data.g2.db'));
    await released;
    expect(fs.readFileSync(path.join(dir, 'data.g2.db'), 'utf-8')).toBe('x');
  });

  it('gives up with the reason and keeps the file when it stays held', async () => {
    const from = path.join(dir, 'data.g2.db.tmp-1');
    fs.writeFileSync(from, 'x');
    const released = await holdWithoutSharing(from, 8000);
    await expect(renameWithRetry(from, path.join(dir, 'data.g2.db'))).rejects.toMatchObject({ code: expect.stringMatching(/EPERM|EACCES|EBUSY/) });
    await released;
    expect(fs.existsSync(from)).toBe(true);
  });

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
