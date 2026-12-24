import { describe, expect, it, vi } from 'vitest';
import type { CommandResult, CommandSpec } from '../../../shared/exec/commandSpec';
import { powershellEncodedArgs } from '../../../shared/os/shellDialect';
import { HUB_RESTART_TIMING, buildHubLauncherScript, buildHubTaskXml, buildSingleRunLauncherScript, endHubProcesses, findHubProcesses, hubWindowsLayout, inspectRegisteredHub, readWindowsUserId, samePrefix, sameTaskDefinition, type SpecRunner } from '../windowsHubService';

const PREFIX = 'C:\\Users\\Foo Bar (Work)\\.azito';

/** The script a task of this definition runs, back from its -EncodedCommand argument. */
function launcherOf(xml: string): string {
  const encoded = /-EncodedCommand ([A-Za-z0-9+/=]+)/.exec(xml)?.[1];
  if (!encoded) throw new Error('the task has no -EncodedCommand');
  return Buffer.from(encoded, 'base64').toString('utf16le');
}

describe('hubWindowsLayout', () => {
  it('puts the pointer under hub\\ and the log under logs\\, beside hub\\', () => {
    expect(hubWindowsLayout(`${PREFIX}\\`)).toEqual({
      prefix: PREFIX,
      hubRoot: `${PREFIX}\\hub`,
      pointer: `${PREFIX}\\hub\\current.txt`,
      logsDir: `${PREFIX}\\logs`,
      logFile: `${PREFIX}\\logs\\hub.log`,
      launcherState: `${PREFIX}\\logs\\hub-launcher.json`,
    });
  });

  it('refuses a prefix that is not an absolute Windows path', () => {
    expect(() => hubWindowsLayout('.azito')).toThrow(/absolute/);
    expect(() => hubWindowsLayout('/home/u/.azito')).toThrow(/absolute/);
  });
});

describe('buildHubTaskXml', () => {
  const xml = buildHubTaskXml({ userId: 'PC\\me', systemRoot: 'C:\\Windows', layout: hubWindowsLayout(PREFIX) });

  it('runs the launcher under conhost.exe --headless, so no console window appears and the version is read at start', () => {
    expect(xml).toContain('<Command>C:\\Windows\\System32\\conhost.exe</Command>');
    expect(xml).toMatch(/<Arguments>--headless C:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe -NoProfile /);
    expect(xml).toContain(`<WorkingDirectory>${PREFIX}\\hub</WorkingDirectory>`);
  });

  it('is a logon task of that user, restarted when it fails', () => {
    expect(xml).toContain('<LogonTrigger>');
    expect(xml).toContain('<UserId>PC\\me</UserId>');
    expect(xml).toContain('<RestartOnFailure>');
  });

  it('has no version in it: an update only switches current.txt', () => {
    expect(xml).not.toMatch(/v\d+\.\d+\.\d+/);
    expect(launcherOf(xml)).toContain(`$hubRoot = '${PREFIX}\\hub'`);
  });
});

describe('buildHubLauncherScript', () => {
  const script = buildHubLauncherScript(hubWindowsLayout(PREFIX), HUB_RESTART_TIMING);

  it('validates the pointer, starts run.ps1 in service mode with the log path, and logs a bad pointer', () => {
    expect(script).toContain("$hubRoot = 'C:\\Users\\Foo Bar (Work)\\.azito\\hub'");
    expect(script).toContain('$pointer = "$hubRoot\\current.txt"');
    expect(script).toContain("-notmatch '^v?[0-9]+\\.[0-9]+\\.[0-9]+([-+.][0-9A-Za-z.-]+)?$'");
    expect(script).toContain('& $run -Service -LogFile $logFile -FollowPid $parentId -FollowStart $parentFt');
    expect(script).toContain('AppendAllText($logFile');
  });

  it('is a loop that reads the pointer again at every start', () => {
    const loop = script.slice(script.indexOf('while ($true) {'));
    expect(loop.startsWith('while ($true) {\n  Stop-IfEnded')).toBe(true);
    expect(loop).toContain('ReadAllText($pointer)');
    expect(loop).toContain('& $run -Service -LogFile $logFile -FollowPid $parentId -FollowStart $parentFt');
  });

  it('does not start the hub again after exit code 0 or after the task was ended', () => {
    expect(script).toContain('exited with code 0: done"; exit 0');
    expect(script).toContain("Log 'task ended: not restarting'; exit 0");
    // The wait is checked second by second, so an /End during it is noticed.
    expect(script).toContain('Start-Sleep -Seconds 1; Stop-IfEnded');
  });

  it('waits base, doubling up to max, starting over after a stable run, and takes the numbers from the timing it was given', () => {
    expect(HUB_RESTART_TIMING).toEqual({ baseSeconds: 5, maxSeconds: 60, stableSeconds: 300 });
    expect(script).toContain('$base = 5; $max = 60; $stable = 300');
    expect(script).toContain('$delay = [Math]::Min($delay * 2, $max)');
    expect(script).toContain('.TotalSeconds -ge $stable) { $delay = $base }');
    expect(buildHubLauncherScript(hubWindowsLayout(PREFIX), { baseSeconds: 1, maxSeconds: 2, stableSeconds: 3 })).toContain('$base = 1; $max = 2; $stable = 3');
  });

  it('waits the longest time when there was no exit code (a bad pointer or a run.ps1 that did not start), and records restarts', () => {
    expect(script).toContain('$wait = $max');
    expect(script).toContain('$stateFile = "$logDir\\hub-launcher.json"');
    expect(script).toContain('Save-State $code');
    expect(script).toContain('start $($restarts + 1) in ${wait}s');
  });

  it('quotes a prefix that contains an apostrophe', () => {
    const quoted = buildHubLauncherScript(hubWindowsLayout("C:\\Users\\O'Neil\\.azito"), HUB_RESTART_TIMING);
    expect(quoted).toContain("$hubRoot = 'C:\\Users\\O''Neil\\.azito\\hub'");
  });
});

describe('the launcher in the task\'s command line', () => {
  it('fits the 8191 characters a command line can have, for a long prefix too', () => {
    const prefix = `C:\\Users\\${'a'.repeat(90)}\\${'b'.repeat(40)}\\.azito`;
    const xml = buildHubTaskXml({ userId: 'PC\\me', systemRoot: 'C:\\Windows', layout: hubWindowsLayout(prefix) });
    const line = /<Command>([^<]*)<\/Command>\s*<Arguments>([^<]*)<\/Arguments>/.exec(xml);
    expect(line).not.toBeNull();
    expect(line![1].length + 1 + line![2].length).toBeLessThan(8191);
  });

  it('is an error, not a task that cannot start, when the prefix is so long that it would not fit', () => {
    const prefix = `C:\\${'a'.repeat(1500)}\\.azito`;
    expect(() => buildHubTaskXml({ userId: 'PC\\me', systemRoot: 'C:\\Windows', layout: hubWindowsLayout(prefix) })).toThrow(/prefix is too long/);
  });
});

describe('a task registered by the launcher that ran the hub once', () => {
  it('is recognised as the same install\'s (so it can be stopped and replaced), flagged singleRun', () => {
    const layout = hubWindowsLayout(PREFIX);
    const current = buildHubTaskXml({ userId: 'PC\\me', systemRoot: 'C:\\Windows', layout });
    const old = current.replace(/-EncodedCommand [A-Za-z0-9+/=]+/, `-EncodedCommand ${powershellEncodedArgs(buildSingleRunLauncherScript(layout)).at(-1)}`);
    expect(old).not.toBe(current);
    expect(inspectRegisteredHub(old, 'C:\\Windows')).toEqual({ prefix: PREFIX, singleRun: true });
  });
});

describe('readWindowsUserId', () => {
  const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
  const answer = (stdout: string, exitCode = 0, stderr = ''): SpecRunner => async () => ({ exitCode, stdout, stderr } as never);

  it('reads the UTF-8 base64 name, also a non-ASCII one', async () => {
    expect(await readWindowsUserId(answer(`${b64('PC\\me')}\r\n`), 'C:\\Windows')).toBe('PC\\me');
    expect(await readWindowsUserId(answer(b64('PC\\山田')), 'C:\\Windows')).toBe('PC\\山田');
  });

  it('asks WindowsIdentity.GetCurrent().Name through an encoded PowerShell, without a shell', async () => {
    const seen: CommandSpec[] = [];
    await readWindowsUserId(async (spec) => { seen.push(spec); return { exitCode: 0, stdout: b64('PC\\me'), stderr: '' } as never; }, 'C:\\Windows');
    expect(seen[0]!.file).toMatch(/powershell\.exe$/i);
    expect(scriptOf(seen[0]!)).toContain('WindowsIdentity]::GetCurrent().Name');
  });

  it('fails with a reason for an empty or unreadable answer and for a non-zero exit, never from the environment', async () => {
    vi.stubEnv('USERDOMAIN', 'WORKGROUP');
    vi.stubEnv('USERNAME', 'x');
    try {
      await expect(readWindowsUserId(answer(''), 'C:\\Windows')).rejects.toThrow(/did not tell which account/);
      await expect(readWindowsUserId(answer('not base64!'), 'C:\\Windows')).rejects.toThrow(/did not tell which account/);
      await expect(readWindowsUserId(answer('', 1, 'denied'), 'C:\\Windows')).rejects.toThrow(/Reading the account the task runs as failed \(exit 1\): denied/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('sameTaskDefinition', () => {
  const xml = (user: string): string => buildHubTaskXml({ userId: user, systemRoot: 'C:\\Windows', layout: hubWindowsLayout(PREFIX) });
  it('ignores the case of the account only', () => {
    expect(sameTaskDefinition(xml('PC\\me'), xml('pc\\ME'))).toBe(true);
    expect(sameTaskDefinition(xml('PC\\me'), xml('PC\\you'))).toBe(false);
  });
});

const scriptOf = (spec: CommandSpec): string => Buffer.from(spec.args[spec.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
const result = (exitCode: number, stdout = '', stderr = ''): CommandResult => ({ exitCode, signal: null, stdout, stderr });

describe('inspectRegisteredHub / samePrefix', () => {
  const generated = (prefix: string): string => buildHubTaskXml({ userId: 'PC\\me', systemRoot: 'C:\\Windows', layout: hubWindowsLayout(prefix) });

  it('reads the prefix back from the XML the Task Scheduler holds for a generated task', () => {
    expect(inspectRegisteredHub(generated(PREFIX), 'C:\\Windows')).toEqual({ prefix: PREFIX, singleRun: false });
  });

  it.each(["C:\\Users\\O'Neil (Work)\\.azito", 'C:\\Users\\O\u2019Neil\\.azito', 'C:\\Users\\O\u2018Neil\u201A\u201B\\.azito'])('round-trips a prefix with quote characters: %s', (prefix) => {
    expect(inspectRegisteredHub(generated(prefix), 'C:\\Windows')).toEqual({ prefix, singleRun: false });
  });

  it('is unknown (undefined) for a definition that is not ours', () => {
    expect(inspectRegisteredHub('<Task></Task>', 'C:\\Windows')).toBeUndefined();
  });

  it('is unknown when the action is not exactly what this code generates for that prefix, even if the $hubRoot line looks right', () => {
    const xml = generated(PREFIX);
    expect(inspectRegisteredHub(xml.replace('conhost.exe', 'cmd.exe'), 'C:\\Windows')).toBeUndefined();
    expect(inspectRegisteredHub(xml.replace('--headless', '--headless -Extra'), 'C:\\Windows')).toBeUndefined();
    expect(inspectRegisteredHub(xml, 'D:\\Windows')).toBeUndefined();
  });

  it('is unknown when the task has any other action than the one generated Exec', () => {
    const xml = generated(PREFIX);
    const extras = [
      '<Exec><Command>C:\\Windows\\System32\\cmd.exe</Command></Exec>',
      '<ComHandler><ClassId>{00000000-0000-0000-0000-000000000000}</ClassId></ComHandler>',
      '<SendEmail><Server>x</Server></SendEmail>',
      '<ShowMessage><Title>t</Title><Body>b</Body></ShowMessage>',
    ];
    for (const extra of extras) {
      expect(inspectRegisteredHub(xml.replace('</Actions>', `${extra}</Actions>`), 'C:\\Windows')).toBeUndefined();
      expect(inspectRegisteredHub(xml.replace(/<Actions\b[^>]*>/, (m) => `${m}${extra}`), 'C:\\Windows')).toBeUndefined();
    }
  });

  it('is unknown with a second Actions element or stray text in Actions, and still known with comments around', () => {
    const xml = generated(PREFIX);
    expect(inspectRegisteredHub(xml.replace('</Actions>', 'text</Actions>'), 'C:\\Windows')).toBeUndefined();
    expect(inspectRegisteredHub(xml.replace('</Actions>', '</Actions><Actions Context="Author"><Exec><Command>x</Command></Exec></Actions>'), 'C:\\Windows')).toBeUndefined();
    expect(inspectRegisteredHub(xml.replace('</Actions>', '<!-- note --></Actions>'), 'C:\\Windows')).toEqual({ prefix: PREFIX, singleRun: false });
  });

  it('ignores case and a trailing separator, and nothing else', () => {
    expect(samePrefix('C:\\Users\\Me\\.azito\\', 'c:\\users\\me\\.AZITO')).toBe(true);
    expect(samePrefix('C:\\Users\\Me\\.azito', 'C:\\Users\\Me\\.azito2')).toBe(false);
  });
});

describe('findHubProcesses', () => {
  it('lists node.exe of this user with an azito-hub.cjs of any version under the hub folder, as the given and the real path, never itself', async () => {
    const run = vi.fn(async (_spec: CommandSpec) => result(0, '4321 133000000000000000\r\nnoise\r\n77 5\r\n'));
    const found = await findHubProcesses(run, 'C:\\Windows', [`${PREFIX}\\hub`, 'D:\\real\\.azito\\hub'], 999);
    expect(found).toEqual([{ pid: 4321, created: '133000000000000000' }, { pid: 77, created: '5' }]);
    const script = scriptOf(run.mock.calls[0][0]);
    expect(script).toContain("[regex]::Escape('C:\\Users\\Foo Bar (Work)\\.azito\\hub\\') + '|' + [regex]::Escape('D:\\real\\.azito\\hub\\')");
    expect(script).toContain('if ($p.Id -eq 999) { continue }');
    // Opened first (the handle pins the id), then the command line / owner / creation date of that id are read and cross-checked.
    expect(script.indexOf('$null = $p.Handle')).toBeLessThan(script.indexOf('Get-CimInstance Win32_Process -Filter "ProcessId = $($p.Id)"'));
    expect(script).toContain('Get-Process -Name node');
    expect(script).toContain('$cim.CreationDate.ToFileTimeUtc() - $started.ToFileTimeUtc()');
    // Gone and another user's are skipped; this user's own process that cannot be verified is an error with its id.
    expect(script).toContain('if (-not $owner.Mine) { continue }');
    expect(script).toContain('throw "Cannot open hub process $($p.Id) to verify it: $openError"');
    // GetOwnerSid answers "access denied" with a non-zero ReturnValue, not an exception: it is kept, and only ReturnValue 0 with a
    // SID may be compared; anything else is an error naming the process and the ReturnValue.
    expect(script).toContain('$r = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid');
    expect(script).toContain('if ($r.ReturnValue -ne 0) { return [pscustomobject]@{ Mine = $null; Reason = "ReturnValue $($r.ReturnValue)" } }');
    expect(script).toContain("Reason = 'ReturnValue 0 but no SID'");
    // One that is ending is left out instead, and only when it is shown to have ended.
    expect(script).toContain('if ($null -eq $owner.Mine) { if (Test-Ended $p.Id $since) { continue }; throw "Cannot tell whose hub process $($p.Id) is (GetOwnerSid: $($owner.Reason))"');
    expect(script).toContain('if ($openError) { if (Test-Ended $p.Id $since) { continue }; throw');
    // The owner is looked at only after the command line matched this hub, so an unrelated node.exe never raises it.
    expect(script.indexOf('$cim.CommandLine -notmatch $pattern')).toBeLessThan(script.indexOf('Get-Owner $cim'));
  });

  it('can be limited to processes whose argument right after azito-hub.cjs is exactly the given word, split by the OS\'s own rule', async () => {
    const run = vi.fn(async (_spec: CommandSpec) => result(0, ''));
    await findHubProcesses(run, 'C:\\Windows', [`${PREFIX}\\hub`], 1, 'update-run');
    await findHubProcesses(run, 'C:\\Windows', [`${PREFIX}\\hub`], 1);
    const limited = scriptOf(run.mock.calls[0][0]);
    expect(limited).toContain('CommandLineToArgvW');
    expect(limited).toContain('$argv = [AzitoArgv]::Split($cim.CommandLine)');
    expect(limited).toContain("$argv[$i].EndsWith('\\azito-hub.cjs', [StringComparison]::OrdinalIgnoreCase) -and $argv[$i + 1] -ceq 'update-run'");
    // The bundle's path, the owner and the creation time are still checked, and the extra test comes before the owner is looked at.
    expect(limited).toContain('$cim.CommandLine -notmatch $pattern');
    expect(limited.indexOf('[AzitoArgv]::Split')).toBeLessThan(limited.indexOf('Get-Owner $cim'));
    expect(scriptOf(run.mock.calls[1][0])).not.toContain('AzitoArgv');
    await expect(findHubProcesses(run, 'C:\\Windows', [`${PREFIX}\\hub`], 1, "x'; calc")).rejects.toThrow(/Not a plain word/);
  });

  it('fails with the script\'s own message', async () => {
    await expect(findHubProcesses(async () => result(1, '', 'boom'), 'C:\\Windows', [`${PREFIX}\\hub`], 1)).rejects.toThrow(/Looking for the hub processes failed.*boom/);
  });
});

describe('endHubProcesses', () => {
  it('does nothing, and starts no PowerShell, when nothing was running', async () => {
    const run = vi.fn(async () => result(0));
    expect(await endHubProcesses(run, 'C:\\Windows', [], 1000)).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });

  it('waits for the grace period before it ends anything, and ends only the same process through the handle it holds', async () => {
    const run = vi.fn(async (_spec: CommandSpec) => result(0, 'forced 4321\r\n'));
    const forced = await endHubProcesses(run, 'C:\\Windows', [{ pid: 4321, created: '133000000000000000' }], 20_000);
    expect(forced).toEqual([4321]);
    const script = scriptOf(run.mock.calls[0][0]);
    expect(script).toContain('Id = 4321; Created = 133000000000000000');
    expect(script).toContain('AddMilliseconds(20000)');
    expect(script.indexOf('AddMilliseconds(20000)')).toBeLessThan(script.indexOf('.Kill()'));
    // The Process object holds a handle ($p.Handle), the start time is read from it, and it is the one that is killed.
    expect(script).toContain('$null = $p.Handle');
    expect(script).toContain('$started -ne $target.Created');
    // Gone or another process: left alone. Exists but cannot be opened to be checked: an error with the id, never "gone".
    expect(script).toContain('throw "Cannot open hub process $($target.Id) to verify it: $reason"');
    expect(script).toContain('$p.Kill()');
    expect(script).not.toContain('Stop-Process');
    // A single process comes back unwrapped, and a PowerShell 5.1 object has no .Count: every count goes through @().
    expect(script).not.toMatch(/(?<!@)\(Get-Alive\)\.Count/);
    expect(script).toContain('@(Get-Alive).Count');
  });

  it('fails when a process would not end', async () => {
    const run = vi.fn(async () => result(1, '', 'A hub process did not end: 9'));
    await expect(endHubProcesses(run, 'C:\\Windows', [{ pid: 9, created: '1' }], 10)).rejects.toThrow(/did not end: 9/);
  });
});
