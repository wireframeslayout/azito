/** As many paths as one command is given, and as many characters of them: a Windows command line is short. */
const PATHS = 200;
const CHARS = 8000;

function chunks(paths: readonly string[]): string[][] {
  const all: string[][] = [[]];
  let chars = 0;
  for (const path of paths) {
    const last = all.at(-1)!;
    if (last.length >= PATHS || chars + path.length > CHARS) {
      all.push([path]);
      chars = path.length;
    } else {
      last.push(path);
      chars += path.length;
    }
  }
  return all.filter((chunk) => chunk.length > 0);
}

/**
 * Of `paths`, those git tracks now, or has had in a commit that HEAD is on or has been on (its reflog, so that a commit
 * that was taken back counts too). `git` runs in the worktree and answers with the output.
 */
export async function trackedEver(git: (...args: string[]) => Promise<string>, paths: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const names = ['--format=', '--name-only', '-z', '--no-renames', 'HEAD', '--'];
  for (const chunk of chunks(paths)) {
    for (const asked of [['ls-files', '-z', '--'], ['log', ...names], ['log', '--walk-reflogs', ...names]]) {
      for (const name of (await git('--literal-pathspecs', ...asked, ...chunk)).split('\0')) {
        found.add(name);
        // A commit's first name follows a line break.
        found.add(name.replace(/^\n+/, ''));
      }
    }
  }
  return new Set(paths.filter((path) => found.has(path)));
}
