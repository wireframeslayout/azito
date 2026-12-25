import fs from 'fs';
import type { RunSpec } from '../../../shared/os/processList';
import { buildCommandSpec } from '../../../shared/exec/commandSpec';
import { powershellEncodedArgs } from '../../../shared/os/shellDialect';

/** What the process list does not say: whose a process is, and its program's name when no command line can be read. */
export interface ProcessInfo {
  owner: 'mine' | 'other' | 'unknown';
  name: string;
}

/** Only processes that are still there are in the answer. */
export type InspectProcesses = (pids: number[]) => Promise<Map<number, ProcessInfo>>;

function inspectLinux(pids: number[], uid: number): Map<number, ProcessInfo> {
  const found = new Map<number, ProcessInfo>();
  for (const pid of pids) {
    try {
      const owner = fs.statSync(`/proc/${pid}`).uid === uid ? 'mine' : 'other';
      found.set(pid, { owner, name: fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() });
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code !== 'ENOENT' && code !== 'ESRCH') found.set(pid, { owner: 'unknown', name: '' });
    }
  }
  return found;
}

async function inspectMac(pids: number[], uid: number, run: RunSpec): Promise<Map<number, ProcessInfo>> {
  const result = await run(buildCommandSpec('ps', ['-o', 'pid=,uid=,comm=', '-p', pids.join(',')], { timeoutMs: 10_000 }));
  // `ps` also exits with 1, silently, when none of the processes is there.
  if (result.exitCode !== 0 && result.stderr.trim() !== '') throw new Error(`Looking at processes failed (exit ${result.exitCode})`);
  const found = new Map<number, ProcessInfo>();
  for (const line of result.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) found.set(Number(m[1]), { owner: Number(m[2]) === uid ? 'mine' : 'other', name: m[3].split('/').pop()! });
  }
  return found;
}

/** `pid owner name` per process. A process whose owner Windows does not tell (another's, or elevated) is `unknown`. */
const windowsScript = (pids: number[]): string => [
  "$ProgressPreference = 'SilentlyContinue'",
  '$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  `foreach ($id in @(${pids.join(',')})) {`,
  '  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id"',
  '  if (-not $p) { continue }',
  "  $owner = 'unknown'",
  "  try { $r = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid -ErrorAction Stop; if ($r.ReturnValue -eq 0 -and $r.Sid) { $owner = if ($r.Sid -eq $me) { 'mine' } else { 'other' } } } catch {}",
  '  "$id $owner $($p.Name)"',
  '}',
].join('\n');

async function inspectWindows(pids: number[], run: RunSpec): Promise<Map<number, ProcessInfo>> {
  const result = await run(buildCommandSpec('powershell.exe', powershellEncodedArgs(windowsScript(pids)), { timeoutMs: 30_000 }));
  if (result.exitCode !== 0) throw new Error(`Looking at processes failed (exit ${result.exitCode})`);
  const found = new Map<number, ProcessInfo>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const m = /^(\d+) (mine|other|unknown) (.*)$/.exec(line.trim());
    if (m) found.set(Number(m[1]), { owner: m[2] as ProcessInfo['owner'], name: m[3] });
  }
  return found;
}

export function processInspector(platform: NodeJS.Platform, uid: number, run: RunSpec): InspectProcesses {
  return async (pids) => {
    if (pids.length === 0) return new Map();
    if (platform === 'win32') return inspectWindows(pids, run);
    return platform === 'linux' ? inspectLinux(pids, uid) : inspectMac(pids, uid, run);
  };
}
