import type { HostEnv } from '../../shared/os/hostEnv';
import { HostProfileError } from '../../shared/os/hostProfile';
import { runCommandSpec, runHostOf } from '../../shared/exec/runCommandSpec';
import { rawRunnerOf } from '../../shared/os/taskScheduler/schtasks';
import { MISAO_SERVICE } from './misao/misaoPaths';
import { DEFAULT_TASK_SCHEDULER_TIMING, createWindowsServiceManager } from './windowsServiceManager';
import { DEFAULT_LAUNCHD_TIMING, LaunchdServiceManager, SystemdServiceManager, type CommandRunner, type ServiceManager, type ServiceManagerKind, type ServiceSpec } from './serviceManager';
import { ownedServiceManager } from './serviceOwnership';

/**
 * The systemd / launchd manager of one service, for the install at `prefix` (the update script is told which kind the hub runs
 * under). The only way the hub makes one: it refuses to change a service that is not that install's (see `serviceOwnership.ts`).
 */
export function serviceManagerOfKind(kind: ServiceManagerKind, spec: ServiceSpec, run: CommandRunner, host: Pick<HostEnv, 'homeDir' | 'uid'>, prefix: string | null): ServiceManager {
  const manager = kind === 'systemd' ? new SystemdServiceManager(run, spec, host.homeDir) : new LaunchdServiceManager(run, spec, host.homeDir, host.uid, DEFAULT_LAUNCHD_TIMING);
  return ownedServiceManager(manager, spec, prefix, host.homeDir);
}

export type ServiceManagerResult = { manager: ServiceManager } | { error: HostProfileError };

/** What `createServiceManager` reads of the host: Windows also needs the temp folder and `%SystemRoot%` (where `schtasks.exe` lives). */
export type ServiceHost = Pick<HostEnv, 'platform' | 'homeDir' | 'uid' | 'tmpDir' | 'systemRoot'>;

/**
 * The service manager of this host: systemd (Linux), launchd (macOS) or the Task Scheduler (Windows; the task is started at
 * the user's logon). Any other OS is `unsupported_host`, with the reason, never a fallback to another manager. `run` is the
 * Unix command runner; the Task Scheduler is driven through `runCommandSpec` (schtasks prints in the OEM code page, which
 * `CommandRunner`'s text output cannot give back).
 */
export function createServiceManager(host: ServiceHost, spec: ServiceSpec, run: CommandRunner, prefix: string | null): ServiceManagerResult {
  if (host.platform === 'linux') return { manager: serviceManagerOfKind('systemd', spec, run, host, prefix) };
  if (host.platform === 'darwin') return { manager: serviceManagerOfKind('launchd', spec, run, host, prefix) };
  if (host.platform === 'win32') {
    const rawRun = rawRunnerOf((command) => runCommandSpec(command, { ...runHostOf(host), rawOutput: true }));
    return { manager: createWindowsServiceManager(host, spec, rawRun, DEFAULT_TASK_SCHEDULER_TIMING) };
  }
  return { error: new HostProfileError('unsupported_host', `This host (${host.platform}) has neither systemd, launchd nor the Task Scheduler, so its service cannot be managed.`) };
}

/**
 * The service manager of the hub's own misao: the same managers as the hub's (systemd / launchd / the Task Scheduler), for the
 * misao service. On Windows the task is registered by `MisaoWindowsInstaller` (see `misaoLocalWindows.ts`), which this manager only
 * reads and starts; no unit template is ever rendered for it.
 */
export function createMisaoServiceManager(host: ServiceHost, run: CommandRunner, prefix: string | null): ServiceManagerResult {
  return createServiceManager(host, MISAO_SERVICE, run, prefix);
}
