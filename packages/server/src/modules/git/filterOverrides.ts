/** The commands `git lfs install` registers. Stopping them would make every large file that was only touched look changed. */
const LFS_COMMANDS = new Set([
  'git-lfs clean -- %f',
  'git-lfs clean %f',
  'git-lfs filter-process',
  'git-lfs filter-process --skip',
]);

const FILTER_KEY = /^filter\.(.*)\.(clean|process)$/;

/**
 * The `-c` arguments that keep git from starting the filter programs of a configuration: `diff` and `status` run a
 * filter's `clean` / `process` command on a file that was edited or only touched. `output` is that of
 * `git config --null --get-regexp` over those keys (`<key>\n<value>\0`, or `<key>\0` for a key with no value). A filter is
 * left as it is only when every command registered under its name is one of Git LFS's own.
 */
export function filterOverrideArgs(output: string): string[] {
  const stopped = new Set<string>();
  for (const entry of output.split('\0')) {
    if (entry === '') continue;
    const end = entry.indexOf('\n');
    const key = end < 0 ? entry : entry.slice(0, end);
    const name = FILTER_KEY.exec(key)?.[1];
    if (name === undefined) throw new Error('git config listed a filter key that cannot be read');
    if (end < 0 || !LFS_COMMANDS.has(entry.slice(end + 1))) stopped.add(name);
  }
  return [...stopped].flatMap((name) => {
    // `-c key=value` is cut at the first `=`: such a name cannot be overridden, so nothing may be counted.
    if (name.includes('=')) throw new Error(`Cannot stop the git filter "${name}": its name holds a "="`);
    return ['-c', `filter.${name}.clean=`, '-c', `filter.${name}.process=`, '-c', `filter.${name}.required=false`];
  });
}
