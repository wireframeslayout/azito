import { createHash } from 'crypto';
import path from 'path';
import { powershellDialect, powershellEncodedArgs } from '../../../shared/os/shellDialect';
import type { SchtasksClient } from '../../../shared/os/taskScheduler/schtasks';
import { buildTaskXml } from '../../../shared/os/taskScheduler/taskDefinition';
import { joinWindowsArgs } from '../../../shared/os/taskScheduler/windowsCommandLine';

// A process the Windows hub spawns lives in the hub task's job and ends with it, so the runner is started by the Task
// Scheduler, as a one-shot task of its own (the way the in-app update is). The runner deletes the task when it ends.

export interface WindowsTaskEnv {
  client: SchtasksClient;
  systemRoot: string;
  /** `DOMAIN\user`, as Windows names the account. */
  userId(): Promise<string>;
}

export function runnerTaskName(dir: string, instance: number): string {
  return `AzitoRunner-${createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 16)}-${instance}`;
}

/** The script keeps the paths out of the task's command line, which conhost.exe re-reads wrongly with spaces in it. */
export function runnerTaskXml(command: string[], cwd: string, userId: string, systemRoot: string): string {
  const script = `& ${command.map(powershellDialect.quote).join(' ')}`;
  const powershell = path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return buildTaskXml({
    userId,
    description: 'AZITO session runner: one conversation, started by the hub (safe to delete when it is not running)',
    executable: path.win32.join(systemRoot, 'System32', 'conhost.exe'),
    argumentsLine: joinWindowsArgs(['--headless', powershell, ...powershellEncodedArgs(script)]),
    workingDirectory: cwd,
    restartOnFailure: { intervalMinutes: 1, count: 1 },
    trigger: 'on-demand',
  });
}

export async function startByTask(env: WindowsTaskEnv, name: string, command: string[], cwd: string): Promise<void> {
  await env.client.register(name, runnerTaskXml(command, cwd, await env.userId(), env.systemRoot));
  try {
    await env.client.start(name);
  } catch (err) {
    await env.client.delete(name).catch(() => undefined); // the reason to report is why it did not start
    throw err;
  }
}
