import { describe, expect, it } from 'vitest';
import { WINDOWS_PROCESS_ENDED, WINDOWS_PROCESS_RECORDS } from './windowsProcessInfo';
import { buildEndProcessesScript, buildProcessPresentScript } from './windowsProcessSweep';

const launcher = buildEndProcessesScript({ image: 'powershell.exe', argument: 'A'.repeat(4000), label: 'agent launcher', endParentConhost: false, hashEncodedCommand: true });
const agent = buildEndProcessesScript({ image: 'node.exe', argument: `--env-file=C:\\${'a'.repeat(240)}\\agent.env`, label: 'agent', endParentConhost: true });
const present = buildProcessPresentScript('misao.exe', `\\\\.\\pipe\\misao-${'a'.repeat(100)}`);

describe('a process that is ending does not stop the Windows process scripts', () => {
  it('says a process has ended only when nothing has its id, or the one with its start time has exited', () => {
    const body = WINDOWS_PROCESS_ENDED.join('\n');
    expect(body).toContain('if (-not $q) { return $true }');
    expect(body).toContain('try { $s = Start-Of $q; if ($at -and $s -eq $at -and $q.HasExited) { return $true } } catch { }');
    expect(body).toContain('if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { return $true }');
    expect(body).toContain('if ($i -ge $max) { return $false }');
  });

  it('never calls a method on a start time that may be $null', () => {
    for (const script of [present, WINDOWS_PROCESS_RECORDS.join('\n')]) {
      // Read-Node and Get-Same are inside a `try` that asks whether the process has ended.
      const outside = script.split('\n').filter((line) => !/^function (Read-Node|Get-Same)/.test(line)).join('\n');
      expect(outside).not.toMatch(/\$(current|live|q|candidate)\.StartTime\./);
      expect(script).toContain('Start-Of $current');
    }
  });

  it('asks that before every stop for an unreadable process in the sweep, and still stops otherwise', () => {
    for (const script of [launcher, agent]) {
      expect(script).toContain('if (-not $elevated -or (Test-Ended $candidate.Id $since)) { return }; throw "Cannot identify process $($_.Id)"');
      expect(script).toContain('if (-not $n.Owner -or -not $n.CommandLine) { if (Test-Ended $candidate.Id $since) { return }; throw "Cannot identify process $($n.ProcessId)" }');
    }
    expect(agent).toContain('if (-not (Test-Ended $p.Id $since)) { throw }');
  });

  it('asks the same in the presence check', () => {
    expect(present).toContain('if (-not $elevated -or (Test-Ended $p.Id $since)) { continue }; throw "Cannot identify process $($p.Id)"');
    expect(present).toContain('if (-not $data[1]) { if (Test-Ended $p.Id $since) { continue }; throw "Cannot read process command line" }');
  });

  it('leaves an unreadable process out of the process records only when it has ended', () => {
    const body = WINDOWS_PROCESS_RECORDS.join('\n');
    expect(body).toContain('if (-not $exe -or -not $info[1]) {');
    expect(body).toContain('if (Test-Ended $p.Id $started $max) { return }');
    expect(body).toContain('$max = if ($patient -and (');
  });
});
