export interface NumstatTotals {
  files: number;
  additions: number;
  deletions: number;
  /** The paths of the binary entries that are not renames. */
  binary: string[];
}

export interface StatusSummary {
  /** Untracked files. A name ending in `/` is a nested repository or worktree, not a file. */
  untracked: number;
  /** The paths of the tracked files that differ from HEAD, both names of a rename or copy. */
  changed: Set<string>;
}

const NUMSTAT_ENTRY = /^(\d+|-)\t(\d+|-)\t/;

/**
 * The totals of `git diff --numstat -z`: `<added>\t<deleted>\t<path>\0`, and for a rename `<added>\t<deleted>\t\0<old>\0<new>\0`.
 * A binary file says `-` for both and counts as a file with no lines.
 */
export function parseNumstat(output: string): NumstatTotals {
  const tokens = output.split('\0');
  const binary: string[] = [];
  let files = 0;
  let additions = 0;
  let deletions = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === '') continue;
    const entry = NUMSTAT_ENTRY.exec(tokens[i]);
    if (!entry) throw new Error('git diff --numstat answered in an unexpected form');
    const path = tokens[i].slice(entry[0].length);
    if (path === '') i += 2;
    else if (entry[1] === '-') binary.push(path);
    files++;
    additions += entry[1] === '-' ? 0 : Number(entry[1]);
    deletions += entry[2] === '-' ? 0 : Number(entry[2]);
  }
  return { files, additions, deletions, binary };
}

/** `git status --porcelain -z -uall`: `XY <path>\0`, a rename or copy entry followed by its old path. */
export function parseStatus(output: string): StatusSummary {
  const tokens = output.split('\0');
  const changed = new Set<string>();
  let untracked = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === '') continue;
    const state = tokens[i].slice(0, 2);
    const path = tokens[i].slice(3);
    if (state === '??') {
      if (!path.endsWith('/')) untracked++;
      continue;
    }
    changed.add(path);
    if (/[RC]/.test(state)) changed.add(tokens[++i]);
  }
  return { untracked, changed };
}
