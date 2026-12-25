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

/** The program, or the script an interpreter runs (what comes before the first option), is Claude Code. */
export function isClaudeCommand(argv: string[]): boolean {
  const firstOption = argv.findIndex((arg) => arg.startsWith('-'));
  return argv.slice(0, firstOption < 0 ? argv.length : firstOption).some((arg) => CLAUDE_PROGRAM.test(arg));
}

/** Opened to create or continue one of these conversations. */
export function opensConversation(argv: string[], ids: ReadonlySet<string>): boolean {
  return argv.some((arg, i) => {
    const [flag, value] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, argv[i + 1]];
    return (flag === '--resume' || flag === '--session-id' || flag === '-r') && value !== undefined && ids.has(value);
  });
}
