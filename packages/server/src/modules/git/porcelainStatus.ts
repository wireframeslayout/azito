export interface StatusEntry {
  path: string;
  untracked: boolean;
}

/** `git status --porcelain -z`: a name comes as it is, whatever is in it. A rename is followed by the name it had. */
export function parsePorcelainStatus(stdout: string): StatusEntry[] {
  const fields = stdout.split('\0').filter((field) => field !== '');
  const entries: StatusEntry[] = [];
  for (let at = 0; at < fields.length; at++) {
    const code = fields[at].slice(0, 2);
    entries.push({ path: fields[at].slice(3), untracked: code === '??' });
    if (/[RC]/.test(code)) at++;
  }
  return entries;
}
