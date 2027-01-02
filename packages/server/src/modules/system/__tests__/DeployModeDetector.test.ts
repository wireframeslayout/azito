import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execFileSync } from 'child_process';

vi.mock('../../../shared/releaseInfo', () => ({
  isReleaseMode: vi.fn(),
}));
vi.mock('child_process', () => ({
  execFileSync: vi.fn(),
}));

import { isReleaseMode } from '../../../shared/releaseInfo';
import { DeployModeDetector } from '../DeployModeDetector';
import { HUB_SERVICE, type ServiceManager } from '../serviceManager';
import { serviceManagerOfKind } from '../createServiceManager';

const mockedIsReleaseMode = vi.mocked(isReleaseMode);
const mockedExecFileSync = vi.mocked(execFileSync);

describe('DeployModeDetector', () => {
  let originalPlatform: PropertyDescriptor | undefined;
  let tmpHome: string;

  beforeEach(() => {
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-deploymode-test-'));
    mockedIsReleaseMode.mockReset();
    mockedExecFileSync.mockReset();
  });

  afterEach(() => {
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  /** This install's (`/opt/azito`) view of the hub's service, with a definition naming `place` when one is given. */
  function service(kind: 'systemd' | 'launchd', place?: string): ServiceManager {
    if (place !== undefined) {
      const file = kind === 'systemd' ? path.join(tmpHome, '.config', 'systemd', 'user', 'azito.service') : path.join(tmpHome, 'Library', 'LaunchAgents', 'com.azito.hub.plist');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, kind === 'systemd' ? `ExecStart=${place}/hub/current/run.sh\n` : `<key>ProgramArguments</key><array><string>${place}/hub/current/run.sh</string></array>`);
    }
    return serviceManagerOfKind(kind, HUB_SERVICE, async () => ({ code: 0, stdout: '', stderr: '' }), { homeDir: tmpHome, uid: 501 }, '/opt/azito');
  }

  function setPlatform(platform: NodeJS.Platform): void {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  }

  it('returns "source" when not running in release mode', () => {
    mockedIsReleaseMode.mockReturnValue(false);
    const detector = new DeployModeDetector(false, 'x64', null);
    expect(detector.detect()).toBe('source');
    expect(detector.canUpdate()).toBe(false);
    expect(detector.serviceManager()).toBeNull();
  });

  it('detects "launchd" on darwin when the launchd plist exists', () => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('darwin');
    const detector = new DeployModeDetector(false, 'x64', service('launchd', '/opt/azito'));
    expect(detector.detect()).toBe('launchd');
    expect(detector.canUpdate()).toBe(true);
    expect(detector.serviceManager()).toBe('launchd');
  });

  it('detects "systemd" when the release-mode user unit is active', () => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('linux');
    mockedExecFileSync.mockReturnValue(Buffer.from('active'));
    const detector = new DeployModeDetector(false, 'x64', service('systemd', '/opt/azito'));
    expect(detector.detect()).toBe('systemd');
    expect(detector.canUpdate()).toBe(true);
  });

  it('falls back to "source" in release mode when systemctl check fails', () => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('linux');
    mockedExecFileSync.mockImplementation(() => {
      throw new Error('systemctl not found');
    });
    const detector = new DeployModeDetector(false, 'x64', service('systemd', '/opt/azito'));
    expect(detector.detect()).toBe('source');
  });

  it.each(['linux', 'darwin'] as const)('is "source" on %s beside the usual hub: the registered service is another install\'s', (platform) => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform(platform);
    mockedExecFileSync.mockReturnValue(Buffer.from('active'));
    const detector = new DeployModeDetector(false, 'x64', service(platform === 'linux' ? 'systemd' : 'launchd', '/home/u/.azito'));
    expect(detector.detect()).toBe('source');
    expect(detector.canUpdate()).toBe(false);
    expect(detector.getDisabledReason()).toContain(path.resolve('/home/u/.azito'));
  });

  it('getDisabledReason explains source, and is null for both service managers', () => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('darwin');
    const launchdDetector = new DeployModeDetector(false, 'x64', service('launchd', '/opt/azito'));
    expect(launchdDetector.getDisabledReason()).toBeNull();

    mockedIsReleaseMode.mockReturnValue(false);
    const sourceDetector = new DeployModeDetector(false, 'x64', null);
    expect(sourceDetector.getDisabledReason()).toMatch(/開発モード/);

    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('linux');
    mockedExecFileSync.mockReturnValue(Buffer.from('active'));
    const systemdDetector = new DeployModeDetector(false, 'x64', service('systemd', '/opt/azito'));
    expect(systemdDetector.getDisabledReason()).toBeNull();
  });

  it('detects "taskscheduler" on Windows when the hub was started by its task, without spawning anything', () => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('win32');
    const detector = new DeployModeDetector(true, 'x64', null);
    expect(detector.detect()).toBe('taskscheduler');
    expect(mockedExecFileSync).not.toHaveBeenCalled();
  });

  it('offers the in-app update on a Windows task (x64), through the update task and not a service manager', () => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('win32');
    const detector = new DeployModeDetector(true, 'x64', null);
    expect(detector.canUpdate()).toBe(true);
    expect(detector.serviceManager()).toBeNull();
    expect(detector.getDisabledReason()).toBeNull();
  });

  it('does not offer the in-app update on a Windows task of an architecture with no release, and says why', () => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('win32');
    const detector = new DeployModeDetector(true, 'arm64', null);
    expect(detector.detect()).toBe('taskscheduler');
    expect(detector.canUpdate()).toBe(false);
    expect(detector.getDisabledReason()).toMatch(/win32-x64.*arm64|arm64.*win32-x64/);
  });

  it('is "source" for a release bundle on Windows that was started by hand, with the way to register the task', () => {
    mockedIsReleaseMode.mockReturnValue(true);
    setPlatform('win32');
    const detector = new DeployModeDetector(false, 'x64', null);
    expect(detector.detect()).toBe('source');
    expect(detector.getDisabledReason()).toMatch(/install\.ps1/);
  });
});
