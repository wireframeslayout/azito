import { leadingProgramWord, programFileName } from '../../../shared/os/shellCommands';

/**
 * Codex 0.164.0 starts one shared background server per `CODEX_HOME` and runs every conversation in it, with the environment of
 * the window that started it (#944). `--no-daemon` keeps a conversation in the window's own process; an older codex refuses the
 * option, so it is added only to a codex whose `--help` lists it.
 */
export const CODEX_NO_DAEMON_FLAG = '--no-daemon';

export function hasNoDaemonFlag(text: string): boolean {
  return /(?:^|\s)['"]?--no-daemon['"]?(?=\s|$)/.test(text);
}

/** Where the flag goes in the words of a codex command (the program first): after `resume` / `fork`, else after the program. */
export function noDaemonWordIndex(words: readonly string[]): number {
  const at = words.findIndex((word, i) => i > 0 && (word === 'resume' || word === 'fork'));
  return at < 0 ? 1 : at + 1;
}

/**
 * Asked of the pane's own shell right before the launch, so that it is the codex that is about to run (its PATH, function,
 * alias or wrapper), with nothing to remember or to look at again after an update. The flag itself is passed, not looked for
 * in the help: codex exits with 2 both for a flag it does not know and for one given twice (a user's alias that adds it
 * already), and prints nothing then, leaving the launch as it was.
 */
export function noDaemonShellWord(program: string): string {
  return `$(${program} ${CODEX_NO_DAEMON_FLAG} --help </dev/null >/dev/null 2>&1 && echo ${CODEX_NO_DAEMON_FLAG})`;
}

/**
 * Where a command line a user wrote takes the flag, or null when it is not a launch of codex's TUI (another program, a
 * subcommand such as `exec` or `login` that refuses the flag) or carries the flag already.
 */
export function noDaemonLineSlot(line: string): { program: string; at: number } | null {
  const leading = leadingProgramWord(line);
  if (leading === null || !/^codex(?:\.(?:cmd|exe))?$/i.test(programFileName(leading.program)) || hasNoDaemonFlag(line)) return null;
  const rest = line.slice(leading.end);
  const subcommand = /^\s+(?:resume|fork)(?=\s|$)/.exec(rest);
  if (subcommand) return { program: leading.written, at: leading.end + subcommand[0].length };
  // Options or a quoted prompt: any other bare word is a subcommand.
  return /^\s*$|^\s+[-'"]/.test(rest) ? { program: leading.written, at: leading.end } : null;
}
