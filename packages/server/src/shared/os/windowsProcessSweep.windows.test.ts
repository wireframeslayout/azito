import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { powershellEncodedArgs } from './shellDialect';
import { WINDOWS_PROCESS_ENDED, WINDOWS_PROCESS_RECORDS } from './windowsProcessInfo';
import { buildEndProcessesScript, buildProcessPresentScript } from './windowsProcessSweep';

/**
 * A living process of this user whose command line cannot be read, on a real Windows: a copy of powershell.exe under a name of its own
 * (so that no other suite's script, which looks for `powershell.exe`, meets it) that empties its own command line in its PEB. "Ending" is
 * that process stopped while the script waits for it: the script's `Start-Sleep` is replaced by one that stops it, so the first look finds
 * it alive and unreadable, and a later one must find it ended.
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

/** `script`, where the first wait of the script stops the process: it is alive when first looked at and has ended at a later look. */
function endingWhileWaited(script: string, pid: number): string {
  return `function Start-Sleep { param($Milliseconds) Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue; Wait-Process -Id ${pid} -ErrorAction SilentlyContinue }\n${script}`;
}

const preamble = [
  '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  '$elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
  ...WINDOWS_PROCESS_RECORDS,
];

describe.skipIf(process.platform !== 'win32' || process.arch !== 'x64')('a process whose command line cannot be read, on a real Windows', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-ci-blank-'));
  const image = path.join(dir, `${NAME}.exe`);
  let child: ChildProcess;

  const alive = (): boolean => { try { process.kill(child.pid!, 0); return true; } catch { return false; } };
  const sweep = (): string => buildEndProcessesScript({ image: `${NAME}.exe`, argument: '--azito-ci-nothing', label: 'ci', endParentConhost: false });
  const records = (): string => [
    ...preamble,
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

    const ending = await run(endingWhileWaited(sweep(), child.pid!));
    expect(ending.code, ending.output).toBe(0);
  }, 180_000);

  it('stops the presence check while it lives, and is absent when it has ended', async () => {
    const script = buildProcessPresentScript(`${NAME}.exe`, '--azito-ci-nothing');
    const living = await run(script);
    expect(living.code, living.output).not.toBe(0);
    expect(living.output).toContain('Cannot read process command line');

    const ending = await run(endingWhileWaited(script, child.pid!));
    expect(ending.code, ending.output).toBe(0);
    expect(ending.output.trim()).toBe('absent');
  }, 180_000);

  it('is in the process records while it lives, and is waited for and left out when it ends, if it is of a program the guards look at', async () => {
    const living = await run(records());
    expect(living.code, living.output).toBe(0);
    expect(living.output.trim()).toBe('found 1 []');

    // The copy's own name is not one the records wait for, so the blank process is read here as the powershell.exe it is a copy of.
    const readAs = [
      ...preamble,
      `$real = Get-Process -Id ${child.pid}`,
      '$read = @(Read-Process ([pscustomobject]@{ Id = $real.Id; ProcessName = \'powershell\'; StartTime = $real.StartTime; Path = $real.Path }))',
      'Write-Output ("read " + $read.Count)',
    ].join('\n');
    const stillThere = await run(readAs);
    expect(stillThere.code, stillThere.output).toBe(0);
    expect(stillThere.output.trim()).toBe('read 1');

    const ending = await run(endingWhileWaited(readAs, child.pid!));
    expect(ending.code, ending.output).toBe(0);
    expect(ending.output.trim()).toBe('read 0');
  }, 180_000);
});

/**
 * `Test-Ended` itself, each way the process under an id can answer. `Get-Process` is replaced by one that hands out the given answers in
 * turn (the last one stays): real process objects where Windows can make them (a living one; an ended one whose handle is held), and made
 * ones for what cannot be arranged (a start time that is gone while the id is still taken).
 */
describe.skipIf(process.platform !== 'win32')('whether a process has ended, on a real Windows', () => {
  it('is yes only for an id nobody has, or the same process with an exit code', async () => {
    const script = [
      ...WINDOWS_PROCESS_ENDED,
      "$living = Get-Process -Id $PID; $since = Start-Of $living",
      "$child = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\\ping.exe') -ArgumentList '-n', '60', '127.0.0.1' -WindowStyle Hidden -PassThru",
      '$ended = Microsoft.PowerShell.Management\\Get-Process -Id $child.Id; $null = $ended.Handle; $endedSince = Start-Of $ended',
      'Stop-Process -Id $child.Id -Force; $ended.WaitForExit()',
      '$unread = [pscustomobject]@{ StartTime = $null; HasExited = $true }',
      'function Get-Process { param($Id, $ErrorAction) $a = $script:answers[[Math]::Min($script:asked, $script:answers.Count - 1)]; $script:asked++; $a }',
      'function Ask($name, $at, [object[]]$sequence) { $script:answers = $sequence; $script:asked = 0; Write-Output ($name + " " + (Test-Ended 1 $at 3)) }',
      "Ask 'exited' $endedSince @($ended)",
      "Ask 'exited-other-start' $since @($ended)",
      "Ask 'living' $since @($living)",
      "Ask 'living-then-exited' $endedSince @($living, $living, $ended)",
      "Ask 'start-unknown' $null @($ended)",
      "Ask 'no-such-id' $since @($null)",
      "Ask 'gone-between-reads' $since @($unread, $null)",
      "Ask 'unreadable' $since @($unread)",
    ].join('\n');
    const result = await run(script);
    expect(result.code, result.output).toBe(0);
    expect(result.output.trim().split(/\r?\n/)).toEqual([
      'exited True', 'exited-other-start False', 'living False', 'living-then-exited True',
      'start-unknown False', 'no-such-id True', 'gone-between-reads True', 'unreadable False',
    ]);
  }, 120_000);
});
