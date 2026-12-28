import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  it.each(['codex', 'codex --x', "codex 'fix it'", 'codex "fix it"', 'codex resume abc', 'codex fork', '/opt/bin/codex --x'])('takes %s', (line) => {
    expect(noDaemonLineSlot(line)).not.toBeNull();
  });

  it.each(['codex exec --x', 'codex login', 'codex mcp list', 'codex --no-daemon', 'codex resume --no-daemon abc', 'claude --x', 'codex-helper', 'codex; ls'])('leaves %s alone', (line) => {
    expect(noDaemonLineSlot(line)).toBeNull();
  });
});

describe('the launch line of codex', () => {
  it('asks the shell after the program for a new conversation, and after resume for a resumed one', () => {
    expect(renderLaunchLine(buildWorkerLaunch('codex', null, null)!, posixDialect)).toMatch(/^codex \$\(codex --help /);
    expect(renderLaunchLine(buildCodexRespawnLaunch('s-1', {}), posixDialect)).toContain(`codex resume ${PROBE} s-1 `);
    expect(renderLaunchLine(withFlags(buildWorkerLaunch('codex', null, null)!, ['resume', 's-1']), posixDialect)).toContain(` resume ${PROBE} s-1`);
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

  /** The arguments a fake codex gets when `launch`'s line runs, under `pipefail`. */
  function argvOf(launch: WorkerLaunch, help: string): string[] {
    dir = mkdtempSync(path.join(tmpdir(), 'azito-nodaemon-'));
    writeFileSync(path.join(dir, 'codex'), `#!/bin/sh\nif [ "$1" = --help ]; then ${help}; exit; fi\nfor a in "$@"; do echo "$a"; done\n`);
    chmodSync(path.join(dir, 'codex'), 0o755);
    const out = execFileSync('bash', ['-o', 'pipefail', '-c', renderLaunchLine(launch, posixDialect)], { env: { PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
    return out.trim().split('\n');
  }

  const supported = `echo '      --no-daemon'; i=0; while [ $i -lt 3000 ]; do echo "more help $i ........................"; i=$((i+1)); done`;

  it('adds the flag for a codex that lists it', () => {
    expect(argvOf(commandLineLaunch("codex --model 'a b'"), supported)).toEqual(['--no-daemon', '--model', 'a b']);
    expect(argvOf(commandLineLaunch('codex resume s-1'), supported)).toEqual(['resume', '--no-daemon', 's-1']);
  });

  it.each([['does not list it', 'echo "  --model"'], ['has a failing help', 'exit 2'], ['reads its input', 'cat >/dev/null']])(
    'starts with the arguments as before for a codex that %s', (_name, help) => {
      expect(argvOf(commandLineLaunch('codex --x'), help)).toEqual(['--x']);
    },
  );
});
