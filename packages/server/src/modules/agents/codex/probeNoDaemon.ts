import { buildCommandSpec, type CommandResult, type CommandSpec } from '../../../shared/exec/commandSpec';
import { powershellDialect, powershellEncodedArgs } from '../../../shared/os/shellDialect';
import { isSafeForCmd } from '../WorkerLaunch';
import { CODEX_NO_DAEMON_FLAG, noDaemonWordIndex } from './noDaemon';

/** Runs a program on the host that will start the worker. */
export type RunOnHost = (spec: CommandSpec) => Promise<CommandResult>;

const PROBE_TIMEOUT_MS = 10_000;

/**
 * The codex a bare name means on the host's PATH: not npm's extensionless sh script, which Windows cannot start. Asked of
 * PowerShell with UTF-8 output: `where.exe` writes in the OEM code page, which would break a path with non-ASCII characters.
 */
async function findOnPath(program: string, run: RunOnHost): Promise<string | null> {
  const script = `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Get-Command -Name ${powershellDialect.quote(program)} -CommandType Application -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source }`;
  const found = await run(buildCommandSpec('powershell.exe', powershellEncodedArgs(script), { timeoutMs: PROBE_TIMEOUT_MS }));
  if (found.exitCode !== 0) return null;
  return found.stdout.split(/\r?\n/).map((line) => line.trim()).find((line) => /\.(?:exe|cmd|bat)$/i.test(line)) ?? null;
}

/**
 * A Windows host starts codex without a shell, so the question the POSIX launch line asks (`noDaemonShellWord`) is asked of the
 * host here. The codex that was asked becomes the program, by its full path, so that the flag never reaches another one (the
 * PATH of the hub or agent may differ from the mux daemon's). When it cannot be told, the launch stays as it was.
 */
export async function withNoDaemonOnWindows(argv: string[], run: RunOnHost): Promise<string[]> {
  const unchanged = (reason: string): string[] => {
    console.warn(`[codex] starting without ${CODEX_NO_DAEMON_FLAG}: ${reason}`);
    return argv;
  };
  const at = noDaemonWordIndex(argv);
  if (at === null) return argv;
  try {
    const program = argv[0];
    const file = /[\\/]/.test(program) ? program : await findOnPath(program, run);
    if (file === null) return unchanged(`${program} was not found on the host's PATH`);
    if (!isSafeForCmd(file)) return unchanged(`cmd.exe would read ${JSON.stringify(file)} again`);
    // The same question as the POSIX line: a codex that does not know the flag, or has it already from a wrapper, exits with 2.
    const probe = await run(buildCommandSpec('cmd.exe', ['/d', '/c', file, CODEX_NO_DAEMON_FLAG, '--help'], { timeoutMs: PROBE_TIMEOUT_MS }));
    if (probe.exitCode !== 0) return unchanged(`${file} ${CODEX_NO_DAEMON_FLAG} --help ended with exit code ${probe.exitCode}`);
    return [file, ...argv.slice(1, at), CODEX_NO_DAEMON_FLAG, ...argv.slice(at)];
  } catch (err) {
    return unchanged(err instanceof Error ? err.message : String(err));
  }
}
