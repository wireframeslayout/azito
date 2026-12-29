import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { posixDialect, powershellDialect } from '../../../shared/os/shellDialect';
import { buildWorkerLaunch, buildWorkerLaunchCommand } from '../LaunchCommand';
import { commandLineLaunch, renderLaunchLine, withFlags, type WorkerLaunch } from '../WorkerLaunch';
import { buildCodexRespawnLaunch } from './launchCommand';
import { noDaemonLineSlot, noDaemonShellWord } from './noDaemon';

const PROBE = noDaemonShellWord('codex');

describe('noDaemonLineSlot', () => {
  it.each([
    'codex', 'codex --x', "codex 'fix it'", 'codex fix', "codex 'explain --no-daemon flag'", 'codex resume abc', 'codex fork', '/opt/bin/codex --x',
    'codex -m exec', 'codex -c a=b fix', 'codex -- exec',
  ])('takes %s', (line) => {
    expect(noDaemonLineSlot(line)).not.toBeNull();
  });

  it.each([
    'codex exec --x', 'codex login', 'codex mcp list', 'codex --yolo exec x', 'codex -c a=b agents', 'codex --no-daemon', 'codex resume --no-daemon abc',
    "codex '--no-daemon'", 'codex --remote ws://h', 'codex --remote=ws://h', 'codex resume --remote ws://h abc',
    'claude --x', 'codex-helper', 'codex; ls', 'codex "fix it"', 'codex --yolo exec "x"', "codex 'unterminated", '',
  ])('leaves %s alone', (line) => {
    expect(noDaemonLineSlot(line)).toBeNull();
  });
});

describe('the launch line of codex', () => {
  it('asks the shell after the program for a new conversation, and after resume for a resumed one', () => {
    expect(renderLaunchLine(buildWorkerLaunch('codex', null, null)!, posixDialect)).toContain(`codex ${PROBE} --dangerously`);
    expect(renderLaunchLine(buildCodexRespawnLaunch('s-1', {}), posixDialect)).toContain(`codex resume ${PROBE} s-1 `);
    expect(renderLaunchLine(withFlags(buildWorkerLaunch('codex', null, null)!, ['resume', 's-1']), posixDialect)).toContain(` resume ${PROBE} s-1`);
  });

  it.each(['--no-daemon', '--remote ws://h', '--remote=ws://h', '--yolo exec', '-c a=b agents'])('asks nothing for the extra arguments %s', (extraArgs) => {
    const launch = buildWorkerLaunch('codex', null, extraArgs)!;
    expect(launch.noDaemonIfSupported).toBeUndefined();
    expect(renderLaunchLine(withFlags(launch, ['resume', 's-1']), posixDialect)).not.toContain('$(');
  });

  it.each(['codex \\--no-daemon', 'codex -C my\\ dir agents', "codex 'a b' \\x"])('asks nothing for %s, whose backslash the shell takes away', (line) => {
    expect(renderLaunchLine(commandLineLaunch(line), posixDialect)).toBe(line);
  });

  it('asks for a backslash inside single quotes, and marks a line with a Windows path for its host to ask', () => {
    expect(renderLaunchLine(commandLineLaunch("codex 'a\\b'"), posixDialect)).toBe(`codex ${PROBE} 'a\\b'`);
    expect(commandLineLaunch('D:\\tools\\codex.exe').noDaemonIfSupported).toBe(true);
  });

  it('asks nothing when the flag is written already, in a PowerShell line, or in a recorded one', () => {
    expect(renderLaunchLine(buildWorkerLaunch('codex', null, '--no-daemon')!, posixDialect)).not.toContain('$(');
    expect(renderLaunchLine(commandLineLaunch('codex --no-daemon'), posixDialect)).toBe('codex --no-daemon');
    expect(renderLaunchLine(commandLineLaunch('codex --x'), powershellDialect)).toBe('codex --x');
    expect(buildWorkerLaunchCommand('codex', null, null, posixDialect)).not.toContain('$(');
    expect(buildWorkerLaunchCommand('generic', null, 'codex --x', posixDialect)).toBe('codex --x');
  });
});

describe.skipIf(process.platform === 'win32')('the launch line in a real shell', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A codex that, like the real one, reads from the left: 2 for a second `--no-daemon`, 0 at `--help`. `parse` runs before anything else. */
  function fakeCodex(parse: string): string {
    dir = mkdtempSync(path.join(tmpdir(), 'azito-nodaemon-'));
    writeFileSync(path.join(dir, 'codex'), `#!/bin/sh\n${parse}\nn=0; for a in "$@"; do case "$a" in --help) exit 0;; --no-daemon) n=$((n+1)); [ $n -gt 1 ] && exit 2;; esac; done\nfor a in "$@"; do echo "$a"; done\n`);
    chmodSync(path.join(dir, 'codex'), 0o755);
    return `${dir}:${process.env.PATH}`;
  }

  const argvOf = (line: string): string[] => line.trim().split('\n');

  function run(launch: WorkerLaunch, parse = ':'): string[] {
    const PATH = fakeCodex(parse);
    return argvOf(execFileSync('bash', ['--norc', '-o', 'pipefail', '-c', renderLaunchLine(launch, posixDialect)], { env: { PATH, HOME: dir }, encoding: 'utf8' }));
  }

  it('adds the flag for a codex that takes it', () => {
    expect(run(commandLineLaunch("codex --model 'a b'"))).toEqual(['--no-daemon', '--model', 'a b']);
    expect(run(commandLineLaunch('codex resume s-1'))).toEqual(['resume', '--no-daemon', 's-1']);
  });

  it.each([
    ['does not know the flag', 'for a in "$@"; do [ "$a" = --no-daemon ] && exit 2; done'],
    ['reads its input', 'cat >/dev/null'],
  ])('starts with the arguments as before, or with one flag, for a codex that %s', (_name, parse) => {
    const args = run(commandLineLaunch('codex --x'), parse);
    expect(args).toEqual(parse.startsWith('cat') ? ['--no-daemon', '--x'] : ['--x']);
  });

  it.each([
    ['an alias', () => "alias codex='codex --no-daemon'"],
    ['a function', () => 'codex() { command codex --no-daemon "$@"; }'],
    ['a wrapper script', () => {
      mkdirSync(path.join(dir, 'wrap'));
      writeFileSync(path.join(dir, 'wrap', 'codex'), `#!/bin/sh\nexec ${dir}/codex --no-daemon "$@"\n`, { mode: 0o755 });
      return `PATH=${dir}/wrap:$PATH`;
    }],
  ])('does not give the flag twice when the user adds it with %s, in an interactive bash', (_name, define) => {
    const PATH = fakeCodex(':');
    writeFileSync(path.join(dir, 'rc'), `${define()}\n`);
    writeFileSync(path.join(dir, '.hushlogin'), ''); // Ubuntu's bash.bashrc otherwise prints its sudo hint on stdout.
    const out = execFileSync('bash', ['--noprofile', '--rcfile', path.join(dir, 'rc'), '-i'], {
      input: `${renderLaunchLine(commandLineLaunch('codex --x'), posixDialect)}\nexit\n`, env: { PATH, HOME: dir }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
    });
    expect(argvOf(out)).toEqual(['--no-daemon', '--x']);
  });
});
