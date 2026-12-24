/** Windows process information helper, compiled within the PowerShell session. */
export const WINDOWS_PROCESS_INFO = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AzitoProcessList {
[DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int id);
[DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
[DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr h, uint access, out IntPtr token);
[DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, IntPtr data, int length, out int returned);
[StructLayout(LayoutKind.Sequential)] struct Basic { public IntPtr reserved1, peb, reserved2a, reserved2b, id, parent; }
[StructLayout(LayoutKind.Sequential)] struct Unicode { public ushort length, maximum; public IntPtr buffer; }
public static string Owner(int id) {
IntPtr h = OpenProcess(0x1000, false, id);
if (h == IntPtr.Zero) return null;
try {
IntPtr token;
if (!OpenProcessToken(h, 8, out token)) return null;
try { using (var identity = new System.Security.Principal.WindowsIdentity(token)) { return identity.User.Value; } }
finally { CloseHandle(token); }
} finally { CloseHandle(h); }
}
public static object[] Read(int id) {
IntPtr h = OpenProcess(0x1000, false, id);
if (h == IntPtr.Zero) return new object[] { 0, null };
try {
int size = Marshal.SizeOf(typeof(Basic)), returned;
IntPtr data = Marshal.AllocHGlobal(size);
long parent = 0;
try { if (NtQueryInformationProcess(h, 0, data, size, out returned) == 0) parent = ((Basic)Marshal.PtrToStructure(data, typeof(Basic))).parent.ToInt64(); }
finally { Marshal.FreeHGlobal(data); }
NtQueryInformationProcess(h, 60, IntPtr.Zero, 0, out size);
if (size <= 0 || size > 1048576) return new object[] { parent, null };
data = Marshal.AllocHGlobal(size);
try {
if (NtQueryInformationProcess(h, 60, data, size, out returned) != 0) return new object[] { parent, null };
var text = (Unicode)Marshal.PtrToStructure(data, typeof(Unicode));
return new object[] { parent, text.buffer == IntPtr.Zero ? null : Marshal.PtrToStringUni(text.buffer, text.length / 2) };
} finally { Marshal.FreeHGlobal(data); }
} finally { CloseHandle(h); }
}
}
'@`;

/**
 * `Test-Ended <id> <start time, UTC> [tries]`: has the process that was found under this id ended, or is it ending? An ending
 * `powershell.exe` of the user is still listed, but its command line (or its token) can no longer be read, and that must not be taken for a
 * process that hides them. `$true` only when that is shown: no process has the id, or the one that has it started at the given time and has
 * an exit code (`HasExited`). It looks again for up to `tries` x 100 ms, since a process can be unreadable a moment before its exit code is
 * set. Anything that cannot be told (no start time, another start time, no right to ask) is `$false`, so the caller stops as before.
 */
export const WINDOWS_PROCESS_ENDED = [
  'function Test-Ended($id, $at, $max = 20) { for ($i = 0; ; $i++) { $q = Get-Process -Id $id -EA 0; if (-not $q -or ($at -and $q.HasExited -and $q.StartTime.ToUniversalTime() -eq $at)) { return $true }; if ($i -ge $max) { return $false }; Start-Sleep -m 100 } }',
];

/**
 * Enumerate processes with the field names consumed by Windows uninstall guards. A process whose program or command line cannot be read
 * is left out only when {@link WINDOWS_PROCESS_ENDED} shows that it has ended; otherwise it is listed with what could be read. It is
 * waited for only when it is one the guards would stop for (the user's own, or unknown to an elevated session, of a program that runs from
 * an install). The script that uses this sets `$me` and `$elevated` before it calls `All`.
 */
export const WINDOWS_PROCESS_RECORDS = [
  WINDOWS_PROCESS_INFO,
  ...WINDOWS_PROCESS_ENDED,
  'function Read-Process($p) {',
  '  $started = $null; try { $started = $p.StartTime.ToUniversalTime() } catch { }',
  '  $info = [AzitoProcessList]::Read($p.Id); $exe = $null',
  '  try { $exe = $p.Path } catch { }',
  '  $owner = [AzitoProcessList]::Owner($p.Id); $current = Get-Process -Id $p.Id -ErrorAction SilentlyContinue',
  '  if (-not $current) { return }; if ($started -and $current.StartTime.ToUniversalTime() -ne $started) { throw "Process changed while inspected" }',
  '  if (-not $started) { $info = @(0, $null); $exe = $null; if ($owner -ne $me) { $owner = $null } }',
  '  if (-not $exe -or -not $info[1]) {',
  "    $max = if (($owner -eq $me -or (-not $owner -and $elevated)) -and @('node', 'misao', 'conhost', 'cmd', 'powershell', 'pwsh') -contains $p.ProcessName) { 20 } else { 0 }",
  '    if (Test-Ended $p.Id $started $max) { return }',
  '  }',
  "  [pscustomobject]@{ ProcessId = $p.Id; ParentProcessId = $info[0]; Name = $p.ProcessName + '.exe'; ExecutablePath = $exe; CommandLine = $info[1]; CreationDate = $started; OwnerSid = $owner }",
  '}',
  'function All { @(Get-Process -ErrorAction Stop | Where-Object { $_.Id -ne $PID } | ForEach-Object { Read-Process $_ }) }',
];
