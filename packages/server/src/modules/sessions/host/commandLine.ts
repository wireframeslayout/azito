// What a process's command line says, argument by argument: whether it is Claude Code, and which conversation it opened.

/** `ps` prints arguments joined by spaces; Windows gives one string split by `CommandLineToArgvW`'s rules. */
export function splitCommandLine(platform: NodeJS.Platform, line: string): string[] {
  if (platform !== 'win32') return line.split(/\s+/).filter(Boolean);
  const args: string[] = [];
  let current = '';
  let quoted = false;
  let started = false;
  for (let i = 0; i < line.length; i++) {
    let slashes = 0;
    while (line[i] === '\\') { slashes++; i++; }
    if (line[i] === '"') {
      current += '\\'.repeat(Math.floor(slashes / 2));
      if (slashes % 2 === 1) current += '"';
      else quoted = !quoted;
      started = true;
      continue;
    }
    current += '\\'.repeat(slashes);
    started ||= slashes > 0;
    if (i >= line.length) break;
    if (!quoted && (line[i] === ' ' || line[i] === '\t')) {
      if (started) args.push(current);
      current = '';
      started = false;
    } else {
      current += line[i];
      started = true;
    }
  }
  return started ? [...args, current] : args;
}

const CLAUDE_PROGRAM = /(^|[\\/])claude(\.(exe|cmd|bat|js|mjs))?$|@anthropic-ai[\\/]claude-code|[\\/]claude[\\/]versions[\\/]/i;

/**
 * Some argument names Claude Code's program or package. Where it stands and what options an interpreter takes are not
 * read: a wrong match only refuses a start, it never ends anything.
 */
export function isClaudeCommand(argv: string[]): boolean {
  return argv.some((arg) => CLAUDE_PROGRAM.test(arg));
}

const INTERPRETER = /(^|[\\/])(node|bun)(\.exe)?$/i;
const PROGRAM_ITSELF = /(^|[\\/])claude(\.exe)?$|[\\/]claude[\\/]versions[\\/][^\\/]+$/i;
const CLAUDE_SCRIPT = /@anthropic-ai[\\/]claude-code[\\/][^\\/]+\.[cm]?js$|(^|[\\/])claude(\.[cm]?js)?$/i;
/** Options of node whose value is the next argument, so that it is not taken for the script. */
const TAKES_VALUE = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions']);
/** Options of node known to take no further argument. */
const STANDS_ALONE = /^(--(max-old-space-size|max-semi-space-size|stack-size)=\d+|--(enable-source-maps|no-warnings|no-deprecation|trace-warnings|trace-deprecation|expose-gc|preserve-symlinks|preserve-symlinks-main))$/;

/**
 * Claude Code itself, for what may be ENDED: the program is claude, or an interpreter whose script is claude's. The script
 * is known only behind options known here: any other (`--run`, `-e`, one this does not know) leaves it unsaid, and what is
 * not said to be claude is not ended. Narrower than `isClaudeCommand`, which only has to refuse.
 */
export function isClaudeProcess(argv: string[]): boolean {
  if (argv.length === 0) return false;
  if (PROGRAM_ITSELF.test(argv[0])) return true;
  if (!INTERPRETER.test(argv[0])) return false;
  for (let i = 1; i < argv.length; i++) {
    if (!argv[i].startsWith('-')) return CLAUDE_SCRIPT.test(argv[i]);
    if (TAKES_VALUE.has(argv[i])) i++;
    else if (!STANDS_ALONE.test(argv[i])) return false;
  }
  return false;
}

/** The conversations a `claude` was opened to create or continue. A fork only reads the one it resumes: it has its own ID. */
export function openedConversations(argv: string[]): string[] {
  const opening = argv.includes('--fork-session') ? ['--session-id'] : ['--session-id', '--resume', '-r'];
  return argv.flatMap((arg, i) => {
    const [flag, value] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, argv[i + 1]];
    return opening.includes(flag) && value !== undefined && !value.startsWith('-') ? [value] : [];
  });
}

/** Opened to create or continue one of these conversations. */
export function opensConversation(argv: string[], ids: ReadonlySet<string>): boolean {
  return openedConversations(argv).some((id) => ids.has(id));
}
