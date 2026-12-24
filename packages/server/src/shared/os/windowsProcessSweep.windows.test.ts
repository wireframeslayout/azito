import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { powershellEncodedArgs } from './shellDialect';
import { WINDOWS_PROCESS_RECORDS } from './windowsProcessInfo';
import { buildEndProcessesScript, buildProcessPresentScript } from './windowsProcessSweep';

/**
 * A living process of this user whose command line cannot be read, on a real Windows: a copy of powershell.exe under a name of its own
 * (so that no other suite's script, which looks for `powershell.exe`, meets it) that empties its own command line in its PEB. "Ending" is
 * that process stopped at the moment the script has found its command line unreadable, by a line put into the generated script there.
 */
const NAME = `azito-ci-blank-${randomBytes(4).toString('hex')}`;
const POWERSHELL = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const BLANK = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AzitoBlank {
[StructLayout(LayoutKind.Sequential)] struct Basic { public IntPtr reserved1, peb, reserved2a, reserved2b, id, parent; }
[DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, ref Basic data, int length, out int returned);
public static void CommandLine() {
Basic basic = new Basic(); int returned;
NtQueryInformationProcess(System.Diagnostics.Process.GetCurrentProcess().Handle, 0, ref basic, Marshal.SizeOf(typeof(Basic)), out returned);
// x64: PEB + 0x20 is ProcessParameters, whose + 0x70 is the CommandLine UNICODE_STRING; its first word is the length.
Marshal.WriteInt16(Marshal.ReadIntPtr(basic.peb, 0x20), 0x70, 0);
}
}
'@
[AzitoBlank]::CommandLine()
[IO.File]::WriteAllText($env:AZITO_CI_READY, 'ready')
Start-Sleep -Seconds 600`;

function run(script: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(POWERSHELL, powershellEncodedArgs(`$ProgressPreference = 'SilentlyContinue'\n${script}`), { timeout: 90_000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ code: err ? 1 : 0, output: `${stdout}${stderr}` });
    });
  });
}

/**
 * `script` with the blank process stopped just before the line that starts with `at`; `looking` is the id of the process that line is
 * looking at, so that it is stopped after it has been read and not before.
 */
function stoppedBefore(script: string, at: string, looking: string, pid: number): string {
  expect(script).toContain(at);
  return script.replace(at, () => `if (${looking} -eq ${pid}) { Stop-Process -Id ${pid} -Force; Wait-Process -Id ${pid} -ErrorAction SilentlyContinue }; ${at}`);
}

describe.skipIf(process.platform !== 'win32' || process.arch !== 'x64')('a process whose command line cannot be read, on a real Windows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-ci-blank-'));
  const image = path.join(dir, `${NAME}.exe`);
  let child: ChildProcess;

  const alive = (): boolean => { try { process.kill(child.pid!, 0); return true; } catch { return false; } };
  const sweep = (): string => buildEndProcessesScript({ image: `${NAME}.exe`, argument: '--azito-ci-nothing', label: 'ci', endParentConhost: false });
  const records = (): string => [
    '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
    ...WINDOWS_PROCESS_RECORDS,
    `$found = @(All | Where-Object { $_.ProcessId -eq ${child.pid} })`,
    'Write-Output ("found " + $found.Count + " [" + ($found | ForEach-Object { $_.CommandLine }) + "]")',
  ].join('\n');

  beforeAll(() => { fs.copyFileSync(POWERSHELL, image); });
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); });

  beforeEach(async () => {
    const ready = path.join(dir, `ready-${randomBytes(4).toString('hex')}`);
    child = spawn(image, powershellEncodedArgs(BLANK), { env: { ...process.env, AZITO_CI_READY: ready }, stdio: 'ignore', windowsHide: true });
    const deadline = Date.now() + 60_000;
    while (!fs.existsSync(ready)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error('The process with an empty command line did not start');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, 90_000);
  afterEach(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    }
  });

  it('stops the sweep while it lives, and not when it has ended', async () => {
    const living = await run(sweep());
    expect(living.code, living.output).not.toBe(0);
    expect(living.output).toContain(`Cannot identify process ${child.pid}`);
    expect(alive()).toBe(true);

    const ending = await run(stoppedBefore(sweep(), 'if (-not $n.Owner -or -not $n.CommandLine)', '$candidate.Id', child.pid!));
    expect(ending.code, ending.output).toBe(0);
  }, 180_000);

  it('stops the presence check while it lives, and is absent when it has ended', async () => {
    const script = buildProcessPresentScript(`${NAME}.exe`, '--azito-ci-nothing');
    const living = await run(script);
    expect(living.code, living.output).not.toBe(0);
    expect(living.output).toContain('Cannot read process command line');

    const ending = await run(stoppedBefore(script, 'if (-not $data[1])', '$p.Id', child.pid!));
    expect(ending.code, ending.output).toBe(0);
    expect(ending.output.trim()).toBe('absent');
  }, 180_000);

  it('is in the process records while it lives, and not when it has ended', async () => {
    const living = await run(records());
    expect(living.code, living.output).toBe(0);
    expect(living.output.trim()).toBe('found 1 []');

    const ending = await run(stoppedBefore(records(), 'if (-not $exe -or -not $info[1])', '$p.Id', child.pid!));
    expect(ending.code, ending.output).toBe(0);
    expect(ending.output.trim()).toBe('found 0 []');
  }, 180_000);
});
