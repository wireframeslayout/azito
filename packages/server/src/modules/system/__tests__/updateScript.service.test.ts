import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const commands = vi.hoisted(() => [] as string[]);
vi.mock('../serviceManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../serviceManager')>()),
  runCommand: async (file: string, args: string[]) => { commands.push(`${file} ${args.join(' ')}`); return { code: 0, stdout: '', stderr: '' }; },
}));

import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { UnixSecretFileGuard } from '../../../shared/os/secretFileGuard';
import { serviceManagerOfKind } from '../createServiceManager';
import { HUB_SERVICE, runCommand } from '../serviceManager';
import { createUnixUpdateBackend } from '../unixUpdateBackend';
import { runUpdate } from '../updateScript';

describe.skipIf(process.platform === 'win32')('update-run beside another install\'s hub service', () => {
  let home: string;
  beforeEach(() => {
    home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azur-')));
    commands.length = 0;
    const unit = path.join(home, '.config', 'systemd', 'user', 'azito.service');
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(unit, '[Service]\nExecStart=/home/u/.azito/hub/current/run.sh\n');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('downloads and switches nothing, and neither its restart nor its rollback reaches the service', async () => {
    const hubDir = path.join(home, 'trial', 'hub');
    fs.mkdirSync(path.join(hubDir, 'v1.0.0'), { recursive: true });
    fs.symlinkSync(path.join(hubDir, 'v1.0.0'), path.join(hubDir, 'current'));
    const download = vi.fn();
    vi.stubGlobal('fetch', download);
    const host = { ...resolveCurrentHostEnv(), platform: 'linux' as const, homeDir: home };
    const dataDir = path.join(home, 'data');
    fs.mkdirSync(dataDir);

    await runUpdate(['--data-dir', dataDir, '--hub-dir', hubDir, '--version', 'v1.1.0', '--old-version', 'v1.0.0', '--service-manager', 'systemd',
      '--tarball-url', 'http://127.0.0.1:1/a.tar.gz', '--sha256sums-url', 'http://127.0.0.1:1/SHA256SUMS'], host, new UnixSecretFileGuard());

    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'update-state.json'), 'utf-8'))).toMatchObject({ status: 'failed', error: expect.stringContaining('/home/u/.azito') });
    expect(download).not.toHaveBeenCalled();
    expect(fs.readlinkSync(path.join(hubDir, 'current'))).toBe(path.join(hubDir, 'v1.0.0'));

    // The steps themselves, were they reached: the manager they are given refuses.
    const backend = createUnixUpdateBackend(hubDir, serviceManagerOfKind('systemd', HUB_SERVICE, runCommand, host, path.join(home, 'trial')), 'linux');
    await expect(backend.restart()).rejects.toThrow('different install');
    await backend.rollback(path.join(hubDir, 'v1.0.0'), true);
    expect(commands).toEqual([]);
  });
});
