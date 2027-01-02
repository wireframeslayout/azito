import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../shared/releaseInfo', () => ({
  getReleaseInfo: () => ({ version: 'v1.0.0', commit: 'abc1234', bundleHash: 'deadbeef', channel: { repo: 'acme/azito-hub' } }),
  getBundleRoot: () => null,
}));
const launched = vi.hoisted(() => [] as string[][]);
vi.mock('child_process', () => ({
  // Both `execFile(file, args, cb)` and `execFile(file, args, options, cb)`.
  execFile: vi.fn((...call: unknown[]) => {
    if (call[0] === 'systemd-run') launched.push(call[1] as string[]);
    (call.at(-1) as (err: null, out: { stdout: string; stderr: string }) => void)(null, { stdout: '', stderr: '' });
  }),
  spawn: vi.fn(),
  execFileSync: vi.fn(),
}));

import { hubAssetNames, type HubInstallHost } from '../hubInstall';
import { SystemUpdateService } from '../SystemUpdateService';
import { UpdateChannelResolver } from '../UpdateChannelResolver';
import { UpdateStateManager, type UpdateState } from '../UpdateStateManager';
import { runUpdate } from '../updateScript';
import type { DeployModeDetector } from '../DeployModeDetector';
import type { DataPaths } from '../../../shared/dataDir';
import type { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { UnixSecretFileGuard } from '../../../shared/os/secretFileGuard';

// The screen's own judgement, loaded by a path the server's type check does not follow into the frontend.
const SCREEN = path.resolve(__dirname, '../../../../../frontend/src/lib/updateView.ts');
interface Screen {
  trackRun(tracked: null, state: UpdateState, now: number): { key: string };
  decideUpdateView(facts: Record<string, unknown>): { view: { kind: string } | null; reload: boolean };
}

// systemd definitions and POSIX paths.
describe.skipIf(process.platform === 'win32')('one update is one run to the screen', () => {
  let dir: string;
  let stateManager: UpdateStateManager;
  const guard = new UnixSecretFileGuard();

  beforeEach(() => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azri-')));
    launched.length = 0;
    stateManager = new UpdateStateManager(path.join(dir, 'update-state.json'), path.join(dir, 'update.log'), guard);
    const unit = path.join(dir, '.config', 'systemd', 'user', 'azito.service');
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(unit, `[Service]\nExecStart=${dir}/prefix/hub/current/run.sh\n`);
    fs.mkdirSync(path.join(dir, 'prefix', 'hub', 'v1.0.0'), { recursive: true });
    fs.symlinkSync(path.join(dir, 'prefix', 'hub', 'v1.0.0'), path.join(dir, 'prefix', 'hub', 'current'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the record the update process writes is the run the screen began to follow', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    const host: HubInstallHost = { platform: 'linux', arch: 'x64', bundleRoot: path.join(dir, 'prefix', 'hub', 'v1.0.0') };
    const names = hubAssetNames('v1.1.0', host);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.includes('/releases/latest')
      ? { ok: true, json: async () => ({ tag_name: 'v1.1.0', body: null, published_at: '2030-01-01T00:00:00Z', assets: [{ name: names.archive, browser_download_url: 'http://127.0.0.1:1/a' }, { name: names.sums, browser_download_url: 'http://127.0.0.1:1/s' }] }) }
      : { ok: false, status: 404, headers: new Headers() })));
    const channel = new UpdateChannelResolver(path.join(dir, 'update-channel.json'), guard);
    channel.updateChannel('acme/azito-hub');
    const detector = { detect: () => 'systemd', canUpdate: () => true, serviceManager: () => 'systemd', getDisabledReason: () => null } as unknown as DeployModeDetector;
    const paths = { dir, updateState: path.join(dir, 'update-state.json'), updateLog: path.join(dir, 'update.log') } as unknown as DataPaths;
    const service = new SystemUpdateService(channel, stateManager, detector, paths, { findByStatus: () => [] } as unknown as SqliteTaskRepository, null, host);

    await expect(service.startUpdate()).resolves.toEqual({ started: true });
    const atStart = stateManager.read()!;
    // The update process comes up a little later, with the arguments the hub gave it.
    vi.setSystemTime(new Date('2030-01-01T00:00:02.000Z'));
    const argv = launched[0]!.slice(launched[0]!.indexOf('update-run') + 1);
    await runUpdate(argv, { ...resolveCurrentHostEnv(), platform: 'linux', homeDir: dir }, guard);
    const written = stateManager.read()!;
    expect(written.steps.length).toBeGreaterThan(0);

    const screen = (await import(/* @vite-ignore */ SCREEN)) as Screen;
    const tracked = screen.trackRun(null, atStart, Date.now());
    const decided = screen.decideUpdateView({
      state: { ...written, status: 'success' }, tracked, recordGone: false, runningVersion: written.toVersion, versionSettled: true,
      followed: tracked.key, watched: tracked.key, dismissed: null, now: Date.now(),
    });
    expect(decided).toMatchObject({ view: { kind: 'success' }, reload: true });
  });

  it('a hub that gives no start (v0.15.0-rc.4 and earlier) leaves the update process to say its own', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-01-01T00:00:05.000Z'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, headers: new Headers() })));
    await runUpdate(['--data-dir', dir, '--hub-dir', path.join(dir, 'prefix', 'hub'), '--version', 'v1.1.0', '--old-version', 'v1.0.0', '--service-manager', 'systemd',
      '--tarball-url', 'http://127.0.0.1:1/a', '--sha256sums-url', 'http://127.0.0.1:1/s'], { ...resolveCurrentHostEnv(), platform: 'linux', homeDir: dir }, guard);
    expect(stateManager.read()!.startedAt).toBe('2030-01-01T00:00:05.000Z');
  });
});
