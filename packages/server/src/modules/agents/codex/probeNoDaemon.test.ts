import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandSpawnError, type CommandSpec } from '../../../shared/exec/commandSpec';
import { withNoDaemonOnWindows, type RunOnHost } from './probeNoDaemon';
import { WINDOWS_CODEX_PATH as CODEX, windowsCodexHost } from './testing/windowsCodexHost';

describe('withNoDaemonOnWindows', () => {
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it('starts the codex it asked, by its path, with the flag', async () => {
    const run = vi.fn((spec: CommandSpec) => windowsCodexHost(spec));
    expect(await withNoDaemonOnWindows(['codex', '--x'], run)).toEqual([CODEX, '--no-daemon', '--x']);
    const [[find], [help]] = run.mock.calls;
    expect(find.file).toBe('powershell.exe');
    expect(Buffer.from(find.args[find.args.length - 1], 'base64').toString('utf16le')).toContain("Get-Command -Name 'codex' -CommandType Application");
    expect([help.file, ...help.args]).toEqual(['cmd.exe', '/d', '/c', CODEX, '--no-daemon', '--help']);
  });

  it('puts the flag after resume', async () => {
    expect(await withNoDaemonOnWindows(['codex', '--x', 'resume', 's-1'], windowsCodexHost)).toEqual([CODEX, '--x', 'resume', '--no-daemon', 's-1']);
  });

  it('asks nothing for a command that must not be given the flag', async () => {
    const run = vi.fn((spec: CommandSpec) => windowsCodexHost(spec));
    expect(await withNoDaemonOnWindows(['codex', '--remote', 'ws://h'], run)).toEqual(['codex', '--remote', 'ws://h']);
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps a path with non-ASCII characters as the host reports it', async () => {
    const path = 'C:\\Users\\山田\\AppData\\Roaming\\npm\\codex.cmd';
    const run: RunOnHost = async (spec) => (spec.file === 'powershell.exe' ? { exitCode: 0, signal: null, stdout: `${path}\r\n`, stderr: '' } : windowsCodexHost(spec));
    expect(await withNoDaemonOnWindows(['codex'], run)).toEqual([path, '--no-daemon']);
  });

  it('asks a codex written with its path, without looking on PATH', async () => {
    const run = vi.fn((spec: CommandSpec) => windowsCodexHost(spec));
    expect(await withNoDaemonOnWindows(['D:\\tools\\codex.exe'], run)).toEqual(['D:\\tools\\codex.exe', '--no-daemon']);
    expect(run).toHaveBeenCalledTimes(1);
  });

  const result = (exitCode: number, stdout: string) => async () => ({ exitCode, signal: null, stdout, stderr: '' });
  it.each<[string, RunOnHost]>([
    ['that does not take the flag, or has it already from a wrapper', (spec) => windowsCodexHost(spec, 2)],
    ['that is not found', result(1, '')],
    ['that cmd.exe would read again', result(0, 'C:\\Program Files (x86)\\codex.cmd\r\n')],
    ['on a host that cannot run it', async () => { throw new CommandSpawnError('ENOENT', 'no powershell.exe'); }],
  ])('leaves the arguments as they were for a codex %s', async (_name, run) => {
    expect(await withNoDaemonOnWindows(['codex', '--x'], run)).toEqual(['codex', '--x']);
  });
});
