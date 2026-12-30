import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import type { HostEnv } from '../shared/os/hostEnv';
import { rollbackCommand } from './rollbackCommand';

let dir: string;
let output: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-rollback-usage-'));
  vi.stubEnv('AZITO_DATA_DIR', path.join(dir, 'data'));
  output = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  process.exitCode = 0;
});
afterEach(() => {
  output.mockRestore();
  vi.unstubAllEnvs();
  process.exitCode = 0;
  fs.rmSync(dir, { recursive: true, force: true });
});

function windowsInstall(currentGeneration: number, targetGeneration: number | string | undefined, pendingAnswers = 1): { host: HostEnv; bundleRoot: string; target: string } {
  const prefix = path.join(dir, 'prefix');
  const bundleRoot = path.join(prefix, 'hub', 'v0.15.0-rc.2');
  const target = path.join(prefix, 'hub', 'v0.15.0-rc.1');
  fs.mkdirSync(bundleRoot, { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(bundleRoot, 'db-generation'), String(currentGeneration));
  fs.writeFileSync(path.join(bundleRoot, 'azito-hub.cjs'), '');
  fs.writeFileSync(path.join(target, 'azito-hub.cjs'), '');
  if (targetGeneration !== undefined) fs.writeFileSync(path.join(target, 'db-generation'), String(targetGeneration));
  fs.writeFileSync(path.join(prefix, 'hub', 'current.txt'), 'v0.15.0-rc.2');
  const data = path.join(dir, 'data');
  fs.mkdirSync(data, { recursive: true });
  const db = new Database(path.join(data, 'data.g2.db'));
  db.exec('CREATE TABLE actions (state TEXT, answer_id TEXT, delivered_at TEXT)');
  for (let i = 0; i < pendingAnswers; i += 1) db.prepare("INSERT INTO actions VALUES ('answered', ?, NULL)").run(`a${i}`);
  db.close();
  return {
    host: { platform: 'win32', arch: 'x64', homeDir: dir, tmpDir: dir, execPath: process.execPath, uid: -1, systemRoot: 'C:\\Windows', windowsPrograms: undefined },
    bundleRoot,
    target,
  };
}

describe('rollback usage', () => {
  it.each([
    [2, 2, 2, 'v0.15.0-rc.1 uses the same database file: what was written after the upgrade stays. Answers and confirmations it does not know about are not shown there; they appear after upgrading again. 2 decided answers have not reached the conversation yet: delivered after upgrading again.'],
    [2, 1, 0, "v0.15.0-rc.1 uses a different database file: what was written after the upgrade is kept in the current version's file and is not shown by it."],
    [2, 'invalid', 2, 'What you see after rolling back depends on whether the earlier version uses the same database file; this cannot be determined here. 2 decided answers have not reached the conversation yet: delivered after upgrading again.'],
  ] as const)('prints the full Windows usage output for generation pair %s -> %s with %s pending answers', async (current, targetGeneration, pendingAnswers, note) => {
    const { host, bundleRoot } = windowsInstall(current, targetGeneration, pendingAnswers);
    const guard = createSecretFileGuard('linux', process.env);
    await rollbackCommand(['--to', 'v0.15.0-rc.1'], host, guard, { bundleRoot, pid: process.pid, secretFileGuard: guard });
    expect(output).toHaveBeenCalledExactlyOnceWith(`Usage: azito rollback [--to <version>] [--accept-unreachable <server>]... [--yes]\n\nStops the hub and puts an earlier installed version back. What is visible after rollback depends on whether that version\nuses the same database file. Without --yes nothing is done.\n--accept-unreachable <server>: go on without checking a server that cannot be reached (repeat for each).\n\n${note}`);
    expect(process.exitCode).toBe(1);
  });

  it('does not make a database claim when --to is absent', async () => {
    const { host, bundleRoot } = windowsInstall(2, 1);
    const guard = createSecretFileGuard('linux', process.env);
    await rollbackCommand([], host, guard, { bundleRoot, pid: process.pid, secretFileGuard: guard });
    expect(output.mock.calls[0]?.[0]).toContain('What you see after rolling back depends on whether the earlier version uses the same database file; this cannot be determined here.');
  });

  it('makes nothing and changes no permissions where the data is, to explain', async () => {
    const { host } = windowsInstall(2, 1);
    const guard = createSecretFileGuard('linux', process.env);
    const explain = () => rollbackCommand([], host, guard, { bundleRoot: null, pid: process.pid, secretFileGuard: guard });
    const missing = path.join(dir, 'missing');
    vi.stubEnv('AZITO_DATA_DIR', missing);
    await explain();
    expect(fs.existsSync(missing)).toBe(false);
    const open = path.join(dir, 'open');
    fs.mkdirSync(open);
    fs.chmodSync(open, 0o755);
    const before = fs.statSync(open).mode;
    vi.stubEnv('AZITO_DATA_DIR', open);
    await explain();
    expect(fs.statSync(open).mode).toBe(before);
  });

  it('still prints usage when the data directory cannot be resolved', async () => {
    const { host } = windowsInstall(2, 1);
    const invalidDataPath = path.join(dir, 'not-a-directory');
    fs.writeFileSync(invalidDataPath, 'file');
    vi.stubEnv('AZITO_DATA_DIR', invalidDataPath);
    const guard = createSecretFileGuard('linux', process.env);
    await rollbackCommand([], host, guard, { bundleRoot: null, pid: process.pid, secretFileGuard: guard });
    expect(output.mock.calls[0]?.[0]).toContain('Without --yes nothing is done.');
    expect(output.mock.calls[0]?.[0]).toContain('this cannot be determined here.');
    expect(process.exitCode).toBe(1);
  });
});
