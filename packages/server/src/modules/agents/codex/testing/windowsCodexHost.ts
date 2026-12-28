import type { CommandResult, CommandSpec } from '../../../../shared/exec/commandSpec';

export const WINDOWS_CODEX_PATH = 'C:\\npm\\codex.cmd';

/** A Windows host's `run` with npm's codex on PATH. `probeExit`: how `codex --no-daemon --help` ends (2: unknown or given twice). */
export async function windowsCodexHost(spec: CommandSpec, probeExit = 0): Promise<CommandResult> {
  if (spec.file === 'powershell.exe') return { exitCode: 0, signal: null, stdout: `C:\\npm\\codex\r\n${WINDOWS_CODEX_PATH}\r\n`, stderr: '' };
  return { exitCode: probeExit, signal: null, stdout: '', stderr: '' };
}
