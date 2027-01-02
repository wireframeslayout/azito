import type { CommandResult } from '../../shared/exec/commandSpec';

/** Where HEAD stood, and how much of its reflog there was: what comes after can be told from what was before. */
export interface HeadMark {
  head: string;
  entries: number;
  /** The newest entry of the reflog then. One that is not found where it should be says that entries have expired. */
  top: string;
}

/** Runs git in the worktree. */
type Git = (...args: string[]) => Promise<CommandResult>;

/** As many paths, or commits, as one command is given, and as many characters of them: a Windows command line is short. */
const PATHS = 200;
const COMMITS = 100;
const CHARS = 8000;

function chunks(values: readonly string[], size: number): string[][] {
  const all: string[][] = [];
  let chars = 0;
  for (const value of values) {
    const last = all.at(-1);
    if (!last || last.length >= size || chars + value.length > CHARS) {
      all.push([value]);
      chars = value.length;
    } else {
      last.push(value);
      chars += value.length;
    }
  }
  return all;
}

async function output(git: Git, ...args: string[]): Promise<string> {
  const { exitCode, stdout, stderr } = await git(...args);
  if (exitCode !== 0) throw new Error(`git ${args.find((arg) => !arg.startsWith('-'))} failed: ${stderr.trim() || `exit ${exitCode}`}`);
  return stdout;
}

/** The entries of HEAD's reflog, the newest first. */
const reflog = async (git: Git): Promise<string[]> => (
  await output(git, 'log', '--walk-reflogs', '--no-show-signature', '--date=unix', '--format=%H%x09%gd%x09%gs', 'HEAD')
).split('\n').filter((line) => line !== '');

/** Null where there is no commit or no reflog: what happens afterwards could not be told. */
export async function headMark(git: Git): Promise<HeadMark | null> {
  const head = await git('rev-parse', '--verify', '--quiet', 'HEAD');
  if (head.exitCode !== 0) return null;
  const entries = await reflog(git);
  return entries.length === 0 ? null : { head: head.stdout.trim(), entries: entries.length, top: entries[0] };
}

/**
 * Of `paths`, which git did not track at `mark`, those it tracks now or has had in a commit since: one made on the way
 * from there to HEAD, or to a commit HEAD has been on meanwhile (so that a commit that was taken back counts too). Only
 * that much of the history is read. All of them, where it cannot be told what has happened since.
 */
export async function trackedSince(git: Git, mark: HeadMark | null, paths: readonly string[]): Promise<Set<string>> {
  const all = new Set(paths);
  if (mark === null || (await git('merge-base', '--is-ancestor', mark.head, 'HEAD')).exitCode !== 0) return all;
  const entries = await reflog(git);
  const fresh = entries.length - mark.entries;
  if (fresh < 0 || entries[fresh] !== mark.top) return all;
  const heads = [...new Set(['HEAD', ...entries.slice(0, fresh).map((entry) => entry.split('\t')[0])])];
  const found = new Set<string>();
  const add = (names: string): void => {
    for (const name of names.split('\0')) {
      found.add(name);
      // A commit's first name follows a line break.
      found.add(name.replace(/^\n+/, ''));
    }
  };
  for (const chunk of chunks(paths, PATHS)) {
    add(await output(git, '--literal-pathspecs', 'ls-files', '-z', '--', ...chunk));
    for (const commits of chunks(heads, COMMITS)) {
      add(await output(
        git, '--literal-pathspecs', 'log', '-m', '--full-history', '--no-show-signature', '--no-renames', '--format=',
        '--name-only', '-z', ...commits, `^${mark.head}`, '--', ...chunk,
      ));
    }
  }
  return new Set(paths.filter((path) => found.has(path)));
}
