// Issue #29 review (independent QC), Important finding 1: defense-in-depth
// alongside SshClient's timeout-message redaction — a plaintext
// --webhook-token/--ui-token could otherwise reach attemptIsolationCleanup's
// `error` field (isolation_report column + audit_log detail) via any error
// message on the harnessInstaller.install() call path, not just the SSH
// timeout this was first found through. Redacts both the CLI-flag form
// (`--webhook-token '...'` / `--ui-token '...'`, single- or double-quoted or
// bare) and any bare 32+ char hex run that looks like a token even without a
// flag name attached.
export function redactSecrets(message: string): string {
  return message
    .replace(/--(webhook-token|ui-token)(\s+)('[^']*'|"[^"]*"|\S+)/gi, '--$1$2[redacted]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[redacted]');
}
