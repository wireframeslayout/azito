// Windows can be set to run no unsigned program (Smart App Control, WDAC, AppLocker), and `misao.exe` is not signed. That is
// told by the number of the error Windows answers a start with, never by its words, which are in the user's language.
import { powershellDialect } from '../../../shared/os/shellDialect';

/** ERROR_ACCESS_DISABLED_BY_POLICY (AppLocker, software restriction) and ERROR_SYSTEM_INTEGRITY_POLICY_VIOLATION (Smart App Control, WDAC). */
const BLOCKED_BY_POLICY = [1260, 4551];
const BLOCKED_ANSWER = new RegExp(`^win32:(${BLOCKED_BY_POLICY.join('|')})$`, 'm');

export const APP_CONTROL_MESSAGE = 'Windows blocks misao.exe: an application control setting (Smart App Control, WDAC or AppLocker) does not let '
  + 'unsigned programs run. Smart App Control is shown under Windows Security > App & browser control; on some versions of Windows it '
  + 'cannot be turned on again once it has been turned off.';

/** Starts `exe --version` once, and prints the Win32 error number when Windows refuses to start it. An absent file prints nothing of that. */
export function buildStartProbeScript(exe: string): string {
  const file = powershellDialect.quote(exe);
  return [
    `if (-not (Test-Path -LiteralPath ${file})) { 'absent'; exit 0 }`,
    'try {',
    '  $info = New-Object System.Diagnostics.ProcessStartInfo',
    `  $info.FileName = ${file}`,
    "  $info.Arguments = '--version'",
    '  $info.UseShellExecute = $false',
    '  $info.RedirectStandardOutput = $true',
    '  $probe = [System.Diagnostics.Process]::Start($info)',
    '  if (-not $probe.WaitForExit(10000)) { $probe.Kill() }',
    "  'started'",
    '} catch {',
    '  $cause = $_.Exception',
    '  while ($cause.InnerException) { $cause = $cause.InnerException }',
    '  if ($cause -is [System.ComponentModel.Win32Exception]) { "win32:$($cause.NativeErrorCode)" } else { throw }',
    '}',
  ].join('\n');
}

export function isBlockedByPolicy(probeOutput: string): boolean {
  return BLOCKED_ANSWER.test(probeOutput.replace(/\r/g, ''));
}
