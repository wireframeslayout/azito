import fs from 'fs';
import path from 'path';

export interface SpawnPlan {
  file: string;
  args: string[];
  windowsVerbatimArguments: boolean;
}

/** What cmd.exe would read as its own syntax: a `.cmd` shim is run through it, so such a word is refused, not escaped. */
const CMD_SPECIAL = /[%^&|<>"!\r\n]/;

/** A PATH is long and nothing in it is secret: its beginning is what is looked at. */
const PATH_SHOWN_CHARS = 1000;

export function notFoundOnPath(name: string, env: Record<string, string>): string {
  const searched = env.Path ?? env.PATH;
  if (!searched) return `${name} was not found on PATH (PATH is not set)`;
  const shown = searched.length > PATH_SHOWN_CHARS ? `${searched.slice(0, PATH_SHOWN_CHARS)}…` : searched;
  return `${name} was not found on PATH (searched: ${shown})`;
}

function findOnPath(name: string, env: Record<string, string>, isFile: (file: string) => boolean): string {
  const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  for (const dir of (env.Path ?? env.PATH ?? '').split(';').filter(Boolean)) {
    for (const ext of extensions) {
      const candidate = path.win32.join(dir, `${name}${ext}`);
      if (isFile(candidate)) return candidate;
    }
  }
  throw new Error(notFoundOnPath(name, env));
}

const isExistingFile = (file: string): boolean => fs.existsSync(file) && fs.statSync(file).isFile();

/**
 * How to start the program. POSIX finds a bare name by itself. On Windows Claude Code may be `claude.cmd` (npm), which
 * only cmd.exe can run, so the name is looked up with PATH and PATHEXT first.
 */
export function planSpawn(
  platform: NodeJS.Platform,
  command: string[],
  args: string[],
  env: Record<string, string>,
  isFile: (file: string) => boolean = isExistingFile,
): SpawnPlan {
  const [program, ...leading] = command;
  const all = [...leading, ...args];
  if (platform !== 'win32') return { file: program, args: all, windowsVerbatimArguments: false };
  const file = path.win32.isAbsolute(program) ? program : findOnPath(program, env, isFile);
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args: all, windowsVerbatimArguments: false };
  // A word with spaces (a path under a user name with one) is quoted; a backslash at its end would escape that quote.
  const bad = all.find((word) => CMD_SPECIAL.test(word) || (/\s/.test(word) && word.endsWith('\\')));
  if (bad !== undefined || CMD_SPECIAL.test(file)) throw new Error(`Cannot pass ${bad ?? file} through cmd.exe`);
  const line = [`"${file}"`, ...all.map((word) => (/\s/.test(word) ? `"${word}"` : word))].join(' ');
  return { file: env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
}
