import path from 'path';
import { buildCommandSpec, type CommandSpec } from '../exec/commandSpec';

const KEYS = ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'];

/**
 * An environment variable as it is kept for the user or the machine (what a process started from now on gets), which a
 * running process need not have. Null when neither has it.
 */
export async function persistedWindowsEnv(
  run: (spec: CommandSpec) => Promise<{ exitCode: number | null; stdout: string }>, systemRoot: string, name: string,
): Promise<string | null> {
  const reg = path.win32.join(systemRoot, 'System32', 'reg.exe');
  for (const key of KEYS) {
    const { exitCode, stdout } = await run(buildCommandSpec(reg, ['query', key, '/v', name], { timeoutMs: 10_000, maxOutputBytes: 64 * 1024 }));
    const value = exitCode === 0 ? new RegExp(`^\\s+${name}\\s+REG_\\w+\\s+(.+?)\\s*$`, 'mi').exec(stdout)?.[1] : undefined;
    if (value) return value;
  }
  return null;
}
