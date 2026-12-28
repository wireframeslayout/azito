import { programFileName, splitPlainWords } from '../../../shared/os/shellCommands';
import { NOT_A_CONVERSATION, readCodexArguments } from './codexArguments';

/**
 * Codex 0.164.0 starts one shared background server per `CODEX_HOME` and runs every conversation in it, with the environment of
 * the window that started it (#944). `--no-daemon` keeps a conversation in the window's own process; an older codex refuses the
 * option, so it is added only to a codex that takes it.
 */
export const CODEX_NO_DAEMON_FLAG = '--no-daemon';

/**
 * Where the flag goes in the words of a codex command (the program first): after `resume` / `fork`, else after the program. Null
 * where it must not be given: a subcommand that is no conversation (`exec`, `login`, …), the flag already there, or `--remote`,
 * which codex refuses together with it.
 */
export function noDaemonWordIndex(words: readonly string[]): number | null {
  const { command, options } = readCodexArguments(words.slice(1));
  if (options.has(CODEX_NO_DAEMON_FLAG) || options.has('--remote')) return null;
  if (command === null) return 1;
  if (NOT_A_CONVERSATION.has(command.word)) return null;
  return command.word === 'resume' || command.word === 'fork' ? command.at + 2 : 1;
}

/**
 * Asked of the pane's own shell right before the launch, so that it is the codex that is about to run (its PATH, function,
 * alias or wrapper), with nothing to remember or to look at again after an update. The flag itself is passed, not looked for
 * in the help: codex exits with 2 both for a flag it does not know and for one given twice (a user's alias that adds it
 * already, before the arguments), and prints nothing then, leaving the launch as it was.
 */
export function noDaemonShellWord(program: string): string {
  return `$(${program} ${CODEX_NO_DAEMON_FLAG} --help </dev/null >/dev/null 2>&1 && echo ${CODEX_NO_DAEMON_FLAG})`;
}

/**
 * Where a command line a user wrote takes the flag, or null when it is not a launch of codex's TUI that takes it
 * ({@link noDaemonWordIndex}) or cannot be split into its arguments.
 */
export function noDaemonLineSlot(line: string): { program: string; at: number } | null {
  const split = splitPlainWords(line);
  if ('reason' in split) return null;
  const [program] = split.words;
  if (!/^codex(?:\.(?:cmd|exe))?$/i.test(programFileName(program.text))) return null;
  const at = noDaemonWordIndex(split.words.map((word) => word.text));
  return at === null ? null : { program: line.slice(0, program.end).trim(), at: split.words[at - 1].end };
}
