// The Task Scheduler of this machine, for starting runners on it: the Windows hub's own, and a Windows agent's.
import { runCommandSpec, runHostOf } from '../../../shared/exec/runCommandSpec';
import type { HostEnv } from '../../../shared/os/hostEnv';
import { SchtasksClient, rawRunnerOf } from '../../../shared/os/taskScheduler/schtasks';
import { readWindowsUserId } from '../../system/windowsHubService';
import type { WindowsTaskEnv } from './windowsLaunch';

export function windowsTaskEnv(hostEnv: HostEnv): WindowsTaskEnv {
  if (!hostEnv.systemRoot) throw new Error('SystemRoot is not set');
  const run = (spec: Parameters<typeof runCommandSpec>[0]) => runCommandSpec(spec, runHostOf(hostEnv));
  return {
    client: new SchtasksClient(rawRunnerOf((spec) => runCommandSpec(spec, { ...runHostOf(hostEnv), rawOutput: true })), hostEnv),
    systemRoot: hostEnv.systemRoot,
    userId: () => readWindowsUserId(run, hostEnv.systemRoot!),
  };
}
