import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

vi.mock('../../../shared/releaseInfo', () => ({
  getReleaseInfo: vi.fn(),
}));

vi.mock('child_process', () => ({
  // promisify(execFile) needs a callback-style function to wrap.
  execFile: vi.fn((_file: string, _args: string[], cb: (err: Error | null, out: { stdout: string; stderr: string }) => void) => {
    cb(null, { stdout: '', stderr: '' });
  }),
  spawn: vi.fn(() => ({ unref: vi.fn() })),
  execFileSync: vi.fn(),
}));

import { execFile, spawn } from 'child_process';
import { getReleaseInfo } from '../../../shared/releaseInfo';
import { hubAssetNames, type HubInstallHost } from '../hubInstall';
import { SystemUpdateService } from '../SystemUpdateService';
import { UpdateChannelResolver } from '../UpdateChannelResolver';
import { UpdateStateManager } from '../UpdateStateManager';
import { DuplicateLoadError, type ServiceManager } from '../serviceManager';
import type { DeployModeDetector } from '../DeployModeDetector';
import type { DataPaths } from '../../../shared/dataDir';
import type { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { UnixSecretFileGuard } from '../../../shared/os/secretFileGuard';

const secretFileGuard = new UnixSecretFileGuard();

const mockedGetReleaseInfo = vi.mocked(getReleaseInfo);
const mockedSpawn = vi.mocked(spawn);
const mockedExecFile = vi.mocked(execFile);

function detectorFor(mode: 'systemd' | 'launchd'): DeployModeDetector {
  return {
    detect: () => mode,
    canUpdate: () => true,
    serviceManager: () => mode,
    getDisabledReason: () => null,
  } as unknown as DeployModeDetector;
}

const taskRepoStub = { findByStatus: () => [] } as unknown as SqliteTaskRepository;

describe('SystemUpdateService.launchUpdateScript', () => {
  let tmpDir: string;
  let dataPaths: DataPaths;
  let channelResolver: UpdateChannelResolver;
  let stateManager: UpdateStateManager;
  let host: HubInstallHost;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-update-launch-test-'));
    dataPaths = {
      dir: tmpDir,
      updateState: path.join(tmpDir, 'update-state.json'),
      updateLog: path.join(tmpDir, 'update.log'),
      updateChannel: path.join(tmpDir, 'update-channel.json'),
    } as unknown as DataPaths;
    // The prefix is NOT the data dir's parent: the hub folder comes from where the running bundle is.
    host = { platform: 'linux', arch: 'x64', bundleRoot: path.join(tmpDir, 'custom-prefix', 'hub', 'v1.0.0') };
    channelResolver = new UpdateChannelResolver(dataPaths.updateChannel, secretFileGuard);
    channelResolver.updateChannel('acme/azito-hub');
    stateManager = new UpdateStateManager(dataPaths.updateState, dataPaths.updateLog, secretFileGuard);

    mockedGetReleaseInfo.mockReturnValue({
      version: 'v1.0.0', commit: 'abc1234', bundleHash: 'deadbeef', channel: { repo: 'acme/azito-hub' },
    });

    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        tag_name: 'v1.1.0',
        body: null,
        published_at: '2026-01-01T00:00:00Z',
        assets: [
          { name: hubAssetNames('v1.1.0', host).archive, browser_download_url: 'https://example.invalid/hub.tar.gz' },
          { name: 'SHA256SUMS', browser_download_url: 'https://example.invalid/SHA256SUMS' },
        ],
      }),
    } as Response)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('launches the update through systemd-run under systemd', async () => {
    const service = new SystemUpdateService(channelResolver, stateManager, detectorFor('systemd'), dataPaths, taskRepoStub, null, host);

    await expect(service.startUpdate()).resolves.toEqual({ started: true });

    expect(mockedSpawn).not.toHaveBeenCalled();
    const [file, args] = mockedExecFile.mock.calls[0];
    expect(file).toBe('systemd-run');
    expect(args).toContain('--service-manager');
    expect(args).toContain('systemd');
    // The hub folder and the bundle the update runs come from the running bundle's location (-Prefix), not from dirname(dataDir).
    const hubDir = path.join(tmpDir, 'custom-prefix', 'hub');
    expect(args![args!.indexOf('--hub-dir') + 1]).toBe(hubDir);
    expect(args).toContain(path.join(hubDir, 'current', 'azito-hub.cjs'));
  });

  it('refuses to start an update when launchd has the hub loaded into both domains, before anything is switched', async () => {
    const hubService = { loadedDomain: async () => { throw new DuplicateLoadError('com.azito.hub', 501, 'Run `azito service stop`, then `azito service start`.'); } } as unknown as ServiceManager;
    const service = new SystemUpdateService(channelResolver, stateManager, detectorFor('launchd'), dataPaths, taskRepoStub, hubService, host);

    const result = await service.startUpdate();

    expect(result).toMatchObject({ started: false, error: expect.stringContaining('azito service stop') });
    expect(mockedSpawn).not.toHaveBeenCalled();
    expect(stateManager.read()).toBeNull();
  });

  it('starts no update when the registered hub service is another install\'s by now', async () => {
    const hubService = { ownership: () => ({ kind: 'different', registered: '/home/u/.azito', own: '/tmp/trial' }), loadedDomain: vi.fn() } as unknown as ServiceManager;
    const service = new SystemUpdateService(channelResolver, stateManager, detectorFor('systemd'), dataPaths, taskRepoStub, hubService, host);

    await expect(service.startUpdate()).resolves.toMatchObject({ started: false, error: expect.stringContaining('/home/u/.azito') });

    expect(mockedExecFile).not.toHaveBeenCalled();
    expect(mockedSpawn).not.toHaveBeenCalled();
    expect(stateManager.read()).toBeNull();
  });

  it('detaches the update process directly under launchd, where systemd-run does not exist', async () => {
    const service = new SystemUpdateService(channelResolver, stateManager, detectorFor('launchd'), dataPaths, taskRepoStub, null, host);

    await expect(service.startUpdate()).resolves.toEqual({ started: true });

    expect(mockedExecFile).not.toHaveBeenCalled();
    const [, args, options] = mockedSpawn.mock.calls[0] as [string, string[], { detached: boolean; stdio: string }];
    expect(args).toContain('update-run');
    expect(args.slice(args.indexOf('--service-manager'))).toEqual(['--service-manager', 'launchd']);
    // Its own session is what lets it outlive the SIGTERM from `kickstart -k`.
    expect(options.detached).toBe(true);
  });
});
