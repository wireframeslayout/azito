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
    expect(run.mock.calls.map(([spec]) => [spec.file, ...spec.args])).toEqual([['where.exe', '$PATH:codex'], ['cmd.exe', '/d', '/c', CODEX, '--help']]);
  });

  it('puts the flag after resume', async () => {
    expect(await withNoDaemonOnWindows(['codex', '--x', 'resume', 's-1'], windowsCodexHost)).toEqual([CODEX, '--x', 'resume', '--no-daemon', 's-1']);
  });

  it('asks a codex written with its path, without looking on PATH', async () => {
    const run = vi.fn((spec: CommandSpec) => windowsCodexHost(spec));
    expect(await withNoDaemonOnWindows(['D:\\tools\\codex.exe'], run)).toEqual(['D:\\tools\\codex.exe', '--no-daemon']);
    expect(run).toHaveBeenCalledTimes(1);
  });

  const result = (exitCode: number, stdout: string) => async () => ({ exitCode, signal: null, stdout, stderr: '' });
  it.each<[string, RunOnHost]>([
    ['whose help does not list the flag', (spec) => windowsCodexHost(spec, '  --model\r\n')],
    ['that is not found', result(1, '')],
    ['that cmd.exe would read again', result(0, 'C:\\Program Files (x86)\\codex.cmd\r\n')],
    ['whose help fails', async (spec) => (spec.file === 'where.exe' ? windowsCodexHost(spec) : result(2, '--no-daemon')())],
    ['on a host that cannot run it', async () => { throw new CommandSpawnError('ENOENT', 'no where.exe'); }],
  ])('leaves the arguments as they were for a codex %s', async (_name, run) => {
    expect(await withNoDaemonOnWindows(['codex', '--x'], run)).toEqual(['codex', '--x']);
  });
});
