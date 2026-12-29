/**
 * Interactive shells of every host OS (POSIX, and Windows's cmd.exe / Windows PowerShell / PowerShell 7). A pane whose foreground
 * command is one of these has no program of its own running in it. Windows names are case-insensitive.
 */
const SHELL_COMMANDS: ReadonlySet<string> = new Set([
  'bash', 'zsh', 'sh', 'fish', 'dash',
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
]);

/** True when `command` (a foreground command name as a mux reports it) is a bare shell. */
export function isBareShellCommand(command: string): boolean {
  return SHELL_COMMANDS.has(command.toLowerCase());
}

/**
 * The file name of a program path of any OS: both `/` and `\` separate, whatever OS the hub runs on (a POSIX hub reads a path from a
 * Windows agent). A path that ends in a separator has no file name and gives `''`.
 */
export function programFileName(programPath: string): string {
  return programPath.slice(Math.max(programPath.lastIndexOf('/'), programPath.lastIndexOf('\\')) + 1);
}

// Characters a shell reads as more than text. A line containing one outside single quotes is not split: on a POSIX host it means
// something, so the same text cannot be given to a program as arguments without changing what it says.
const SHELL_SYNTAX = /["`$&|;<>()%^!\r\n]/;

export interface PlainWord {
  text: string;
  /** Where the word ends in the line. */
  end: number;
}

/**
 * The words of a command line made of plain and `'single quoted'` words only (inside single quotes everything is text, as in sh), or
 * why it is not one: anything a shell would interpret (`"`, `$`, `|`, `;`, `&`, `<`, `>`, parentheses, `%`, `^`, `!`, a backquote, a
 * newline, `\'`) means something else than the text says.
 */
export function splitPlainWords(line: string): { words: PlainWord[] } | { reason: string } {
  const words: PlainWord[] = [];
  let current: string | null = null;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ' || ch === '\t') {
      if (current !== null) words.push({ text: current, end: i });
      current = null;
      i++;
      continue;
    }
    current ??= '';
    if (ch === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) return { reason: 'it has an unterminated single quote' };
      current += line.slice(i + 1, close);
      i = close + 1;
      continue;
    }
    if (ch === '\\' && line[i + 1] === "'") return { reason: "it escapes a quote with a backslash (\\')" };
    if (SHELL_SYNTAX.test(ch)) return { reason: `it contains ${JSON.stringify(ch)}, which a shell would interpret` };
    current += ch;
    i++;
  }
  if (current !== null) words.push({ text: current, end: line.length });
  return words.length === 0 ? { reason: 'it is empty' } : { words };
}
