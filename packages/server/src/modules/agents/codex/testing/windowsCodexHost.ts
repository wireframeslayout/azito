import type { CommandResult, CommandSpec } from '../../../../shared/exec/commandSpec';

export const WINDOWS_CODEX_PATH = 'C:\\npm\\codex.cmd';

/** A Windows host's `run` with npm's codex on PATH, whose help lists `--no-daemon` unless `help` says otherwise. */
export async function windowsCodexHost(spec: CommandSpec, help = '      --no-daemon\r\n'): Promise<CommandResult> {
  const stdout = spec.file === 'powershell.exe' ? `C:\\npm\\codex\r\n${WINDOWS_CODEX_PATH}\r\n` : help;
  return { exitCode: 0, signal: null, stdout, stderr: '' };
}
