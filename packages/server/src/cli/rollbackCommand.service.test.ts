import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const commands = vi.hoisted(() => [] as string[]);
vi.mock('../modules/system/serviceManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modules/system/serviceManager')>()),
  runCommand: async (file: string, args: string[]) => { commands.push(`${file} ${args.join(' ')}`); return { code: 0, stdout: '', stderr: '' }; },
}));
// What is under test is which service the command hands the rollback: it stops and starts the hub, and does nothing else here.
const started = vi.hoisted(() => [] as boolean[]);
vi.mock('../modules/system/generation/rollback', () => ({
  unfinishedRollback: () => false,
  runRollback: async (host: { stopHub(): Promise<void>; startHub(): Promise<boolean> }) => {
    await host.stopHub();
    started.push(await host.startHub());
  },
}));

import { resolveCurrentHostEnv } from '../shared/os/hostEnv';
import { UnixSecretFileGuard } from '../shared/os/secretFileGuard';
import { rollbackCommand } from './rollbackCommand';

describe.skipIf(process.platform === 'win32')('azito rollback and the hub service of this machine', () => {
  let home: string;
  let errors: string[];
  let output: string[];

  beforeEach(() => {
    home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azrs-')));
    commands.length = 0;
    started.length = 0;
    errors = [];
    output = [];
    vi.stubEnv('AZITO_DATA_DIR', path.join(home, 'data'));
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.join(' ')); });
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { output.push(a.join(' ')); });
    process.exitCode = undefined;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
    process.exitCode = undefined;
  });

  const rollBack = async (execStart: string): Promise<void> => {
    const unit = path.join(home, '.config', 'systemd', 'user', 'azito.service');
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(unit, `[Service]\nExecStart=${execStart}\n`);
    const bundleRoot = path.join(home, 'trial', 'hub', 'v0.0.0');
    await rollbackCommand(['--to', 'v0.0.0', '--yes'], { ...resolveCurrentHostEnv(), platform: 'linux', homeDir: home }, new UnixSecretFileGuard(), { bundleRoot, pid: 1, secretFileGuard: new UnixSecretFileGuard() });
  };

  it('rolls an install back as one without a service, when the registered one is another install\'s, and calls nothing of it', async () => {
    await rollBack('/home/u/.azito/hub/current/run.sh');
    expect(errors).toEqual([]);
    expect(output.join('\n')).toContain('This install has no hub service (the registered one belongs to /home/u/.azito): the hub has to be stopped by hand.');
    expect(started).toEqual([false]);
    expect(commands).toEqual([]);
  });

  it('refuses when whose the registered service is cannot be told', async () => {
    await rollBack('/usr/bin/other');
    expect(errors.join('\n')).toContain('could not be confirmed');
    expect(started).toEqual([]);
    expect(commands).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});
