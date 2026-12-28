/** Codex's command line as its arguments, read the same way for a launch line and for a running process. */

/** Subcommands that are not a conversation in a terminal. A window's Codex is started without one, or with `resume` / `fork`. */
export const NOT_A_CONVERSATION: ReadonlySet<string> = new Set([
  'agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'mcp-server', 'plugin', 'app-server', 'remote-control', 'completion',
  'update', 'doctor', 'sandbox', 'debug', 'apply', 'a', 'queue', 'archive', 'unarchive', 'delete', 'migrate-rollouts',
  'migrate-nfs-db', 'cloud', 'exec-server', 'features', 'help',
]);

/** Options written before a subcommand that take the next argument as their value. */
const TAKES_VALUE: ReadonlySet<string> = new Set([
  '-c', '--config', '--enable', '--disable', '--remote', '--remote-auth-token-env', '-i', '--image', '-m', '--model',
  '--local-provider', '-p', '--profile', '-s', '--sandbox', '-a', '--ask-for-approval', '-C', '--cd', '--add-dir',
]);

export interface CodexArguments {
  /** The first argument that is neither an option nor an option's value: a subcommand or a prompt. */
  command: { word: string; at: number } | null;
  /** The names of the options given (`--remote` for `--remote=x`). */
  options: ReadonlySet<string>;
}

/** Reads the arguments after the program, up to `--`. */
export function readCodexArguments(args: readonly string[]): CodexArguments {
  let command: CodexArguments['command'] = null;
  const options = new Set<string>();
  for (let at = 0; at < args.length && args[at] !== '--'; at++) {
    const argument = args[at];
    if (!argument.startsWith('-')) {
      command ??= { word: argument, at };
      continue;
    }
    options.add(argument.split('=', 1)[0]);
    if (TAKES_VALUE.has(argument)) at++;
  }
  return { command, options };
}
