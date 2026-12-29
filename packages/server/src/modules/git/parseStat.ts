export interface NumstatTotals {
  files: number;
  additions: number;
  deletions: number;
}

const NUMSTAT_ENTRY = /^(\d+|-)\t(\d+|-)\t/;

/**
 * The totals of `git diff --numstat -z`: `<added>\t<deleted>\t<path>\0`, and for a rename `<added>\t<deleted>\t\0<old>\0<new>\0`.
 * A binary file says `-` for both and counts as a file with no lines.
 */
export function parseNumstat(output: string): NumstatTotals {
  const tokens = output.split('\0');
  let files = 0;
  let additions = 0;
  let deletions = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === '') continue;
    const entry = NUMSTAT_ENTRY.exec(tokens[i]);
    if (!entry) throw new Error('git diff --numstat answered in an unexpected form');
    if (tokens[i].length === entry[0].length) i += 2;
    files++;
    additions += entry[1] === '-' ? 0 : Number(entry[1]);
    deletions += entry[2] === '-' ? 0 : Number(entry[2]);
  }
  return { files, additions, deletions };
}

/**
 * The untracked files of `git status --porcelain -z -uall`. A rename or copy entry is followed by its old path, which is not
 * an entry. A name ending in `/` is a nested repository or worktree, not a file.
 */
export function countUntrackedFiles(output: string): number {
  const tokens = output.split('\0');
  let untracked = 0;
  for (let i = 0; i < tokens.length; i++) {
    const state = tokens[i].slice(0, 2);
    if (state === '??') {
      if (!tokens[i].endsWith('/')) untracked++;
    } else if (/[RC]/.test(state)) {
      i++;
    }
  }
  return untracked;
}
