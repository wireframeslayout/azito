/** The commands `git lfs install` registers. Stopping them would make every large file that was only touched look changed. */
const LFS_COMMANDS: Record<'clean' | 'smudge' | 'process', ReadonlySet<string>> = {
  clean: new Set(['git-lfs clean -- %f', 'git-lfs clean %f']),
  smudge: new Set(['git-lfs smudge -- %f', 'git-lfs smudge %f', 'git-lfs smudge --skip -- %f', 'git-lfs smudge --skip %f']),
  process: new Set(['git-lfs filter-process', 'git-lfs filter-process --skip']),
};

/** The configuration keys `filterOverrideArgs` reads, as the pattern of `git config --get-regexp`. */
export const FILTER_CONFIG_PATTERN = String.raw`^(filter\..*\.(clean|smudge|process)|lfs\.extension\..*\.clean)$`;

const FILTER_KEY = /^filter\.(.*)\.(clean|smudge|process)$/;
/** Programs Git LFS registers for `clean`, `smudge` and `process`. A repository's `.lfsconfig` cannot register one: Git LFS ignores it there. */
const LFS_EXTENSION_KEY = /^lfs\.extension\..*\.clean$/;

/**
 * The `-c` arguments that keep git from starting the filter programs of a configuration: `diff` and `status` run a
 * filter's `clean` / `smudge` / `process` command on a file that was edited or only touched. `output` is that of
 * `git config --null --get-regexp` over {@link FILTER_CONFIG_PATTERN} (`<key>\n<value>\0`, or `<key>\0` for a key with no
 * value). A filter is left as it is only when every command registered under its name is one of Git LFS's own, and no
 * Git LFS extension is registered.
 */
export function filterOverrideArgs(output: string): string[] {
  const names = new Map<string, Set<'clean' | 'smudge' | 'process'>>();
  const foreign = new Set<string>();
  let extended = false;
  for (const entry of output.split('\0')) {
    if (entry === '') continue;
    const end = entry.indexOf('\n');
    const key = end < 0 ? entry : entry.slice(0, end);
    if (LFS_EXTENSION_KEY.test(key)) {
      extended = true;
      continue;
    }
    const name = FILTER_KEY.exec(key)?.[1];
    if (name === undefined) throw new Error('git config listed a filter key that cannot be read');
    const kind = FILTER_KEY.exec(key)![2] as 'clean' | 'smudge' | 'process';
    const keys = names.get(name) ?? new Set<'clean' | 'smudge' | 'process'>();
    keys.add(kind);
    names.set(name, keys);
    const command = end < 0 ? '' : entry.slice(end + 1);
    if (end < 0 || !LFS_COMMANDS[kind].has(command)) foreign.add(name);
  }
  return [...names].flatMap(([name, keys]) => {
    // Bytes that are not UTF-8 were lost in reading the name, and `-c key=value` is cut at the first `=`: such a filter
    // cannot be overridden, so nothing may be counted.
    if (name.includes('\uFFFD')) throw new Error('Cannot stop a git filter whose name is not valid UTF-8');
    if (!extended && !foreign.has(name)) return [];
    if (name.includes('=')) throw new Error(`Cannot stop the git filter "${name}": its name holds a "="`);
    return [...keys].flatMap((key) => ['-c', `filter.${name}.${key}=`]).concat(['-c', `filter.${name}.required=false`]);
  });
}
