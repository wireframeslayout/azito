import type { CommandResult } from '../../shared/exec/commandSpec';
import type { IFileOps } from '../../shared/fs/fileOps';
import { isHostPathContained, pathApiFor } from '../../shared/os/hostPath';
import type { FileDiff } from './DiffParser';
import { normalizeGitPath } from './gitPath';

export type ReadGit = (...args: string[]) => Promise<CommandResult>;
/** Git for one folder, with the guards of a read that a screen makes. */
export interface ProtectedGit {
  git: ReadGit;
  loadFilterOverrides(): Promise<void>;
}

const MAX_SUBMODULES = 50;
const BUDGET_MS = 10_000;
const CONCURRENCY = 4;

export interface DirtySubmodules {
  /** The checked-out commit of each submodule with a change or a new file inside, by its path from the top of the repository. */
  heads: Map<string, string>;
  /** False when some were not looked at (too many, too slow, unreadable). */
  complete: boolean;
}

export interface SubmoduleSearch {
  ops: Pick<IFileOps, 'platform' | 'stat' | 'realpath'>;
  /** Any folder of the repository. */
  dirPath: string;
  gitFor(dirPath: string, timeoutMs: () => number): ProtectedGit;
  budgetMs?: number;
}

async function output(command: Promise<CommandResult>): Promise<string> {
  const { exitCode, stdout, stderr } = await command;
  if (exitCode !== 0) throw new Error(stderr.trim() || `exit ${exitCode}`);
  return stdout;
}

/** The paths `.gitmodules` names that the index holds as submodules. */
export async function submodulePaths(git: ReadGit, modulesFile: string): Promise<string[]> {
  const modules = await git('config', '--no-includes', '--null', '--file', modulesFile, '--get-regexp', String.raw`^submodule\..*\.path$`);
  // Exit 1: there is no such file, or it names none.
  if (modules.exitCode === 1) return [];
  const named = (await output(Promise.resolve(modules))).split('\0').filter((entry) => entry !== '').map((entry) => entry.slice(entry.indexOf('\n') + 1));
  if (named.length === 0) return [];
  const index = await output(git('ls-files', '--stage', '-z', '--', ...new Set(named.map((path) => `:(literal)${path}`))));
  return index.split('\0').filter((entry) => entry.startsWith('160000 ')).map((entry) => entry.slice(entry.indexOf('\t') + 1));
}

/**
 * Looks into each submodule by itself, with its own filter programs stopped: the parent's `git diff` would start them, so it is
 * told to pass over what was changed inside. A submodule whose folder or Git folder is outside the repository is not looked
 * into, and one that `.gitmodules` does not name is left out: git still says when its commit changed, not what changed inside.
 */
export async function findDirtySubmodules({ ops, dirPath, gitFor, budgetMs = BUDGET_MS }: SubmoduleSearch): Promise<DirtySubmodules> {
  const heads = new Map<string, string>();
  const end = Date.now() + budgetMs;
  const left = (): number => Math.max(1, end - Date.now());
  const api = pathApiFor(ops.platform);
  let complete = true;
  const giveUp = (what: string, err: unknown): void => {
    complete = false;
    console.warn(`Could not look for changes in ${what}: ${err instanceof Error ? err.message : String(err)}`);
  };

  /** The commit of a submodule that has changes, else null. */
  const dirtyHead = async (path: string, root: string, commonDir: string): Promise<string | null> => {
    const child = api.join(root, ...path.split('/'));
    if ((await ops.stat(child, { followLinks: false }))?.kind !== 'directory') return null;
    const realChild = await ops.realpath(child);
    if (!isHostPathContained(ops.platform, { target: realChild, allowedRoot: root })) return null;
    const { git, loadFilterOverrides } = gitFor(child, left);
    // Not checked out.
    if (!(await ops.stat(api.join(child, '.git'), { followLinks: false }))) return null;
    const [top, gitDir] = (await output(git('rev-parse', '--show-toplevel', '--absolute-git-dir'))).split(/\r?\n/);
    const [realTop, realGitDir] = await Promise.all([top, gitDir].map((path) => ops.realpath(normalizeGitPath(ops.platform, path))));
    if (realTop !== realChild) return null;
    if (![commonDir, realChild].some((allowedRoot) => isHostPathContained(ops.platform, { target: realGitDir, allowedRoot }))) return null;
    const head = (await output(git('rev-parse', 'HEAD'))).trim();
    await loadFilterOverrides();
    return (await output(git('status', '--porcelain', '-unormal', '--ignore-submodules=dirty'))) === '' ? null : head;
  };

  try {
    const top = normalizeGitPath(ops.platform, await output(gitFor(dirPath, left).git('rev-parse', '--show-toplevel')));
    const { git } = gitFor(top, left);
    const paths = await submodulePaths(git, api.join(top, '.gitmodules'));
    if (paths.length === 0) return { heads, complete };
    if (paths.length > MAX_SUBMODULES) giveUp(`the submodules of ${dirPath}`, `only the first ${MAX_SUBMODULES} of ${paths.length} are looked at`);
    const root = await ops.realpath(top);
    const commonDir = await ops.realpath(api.resolve(top, normalizeGitPath(ops.platform, await output(git('rev-parse', '--git-common-dir')))));
    const waiting = paths.slice(0, MAX_SUBMODULES);
    const worker = async (): Promise<void> => {
      for (let path = waiting.shift(); path !== undefined; path = waiting.shift()) {
        try {
          if (Date.now() >= end) throw new Error('out of time');
          const head = await dirtyHead(path, root, commonDir);
          if (head !== null) heads.set(path, head);
        } catch (err) {
          giveUp(`the submodule ${path}`, err);
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  } catch (err) {
    giveUp(`the submodules of ${dirPath}`, err);
  }
  return { heads, complete };
}

const GROUPS = ['staged', 'unstaged', 'untracked'];

/** Staged, then unstaged, then untracked files, each by name. */
export function sortFiles(files: readonly FileDiff[]): FileDiff[] {
  const groupOf = (file: FileDiff): number => GROUPS.indexOf(file.group ?? 'unstaged');
  return [...files].sort((a, b) => groupOf(a) - groupOf(b) || (a.file < b.file ? -1 : Number(a.file > b.file)));
}

/** The change git shows of a submodule whose commit is the same and whose files are not. */
const dirtyChange = (line: string): Pick<FileDiff, 'additions' | 'deletions' | 'hunks'> => ({
  additions: 1, deletions: 1,
  hunks: [{
    oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, header: '@@ -1 +1 @@',
    lines: [{ type: 'del', content: line, oldLine: 1, newLine: null }, { type: 'add', content: `${line}-dirty`, oldLine: null, newLine: 1 }],
  }],
});

/**
 * Says of each submodule with changes inside that it is `-dirty`, as git does: on the new side of the change of its commit
 * that is in the diff already, else as a change of its own. `group`: the one such a change belongs to, where files have one.
 */
export function withDirtySubmodules(files: readonly FileDiff[], heads: ReadonlyMap<string, string>, group?: FileDiff['group']): FileDiff[] {
  const marked = new Set<string>();
  const result = files.map((file): FileDiff => {
    const head = heads.get(file.file);
    const line = `Subproject commit ${head}`;
    if (head === undefined) return file;
    // Only renamed: git shows no line of it to mark.
    if (file.status === 'R' && file.hunks.length === 0) {
      marked.add(file.file);
      return { ...file, ...dirtyChange(line), ...(group && { group }) };
    }
    if (!file.hunks.some((hunk) => hunk.lines.some(({ type, content }) => type === 'add' && content === line))) return file;
    marked.add(file.file);
    const hunks = file.hunks.map((hunk) => ({
      ...hunk, lines: hunk.lines.map((shown) => (shown.type === 'add' && shown.content === line ? { ...shown, content: `${line}-dirty` } : shown)),
    }));
    return { ...file, hunks, ...(group && { group }) };
  });
  for (const [path, head] of heads) {
    if (marked.has(path)) continue;
    result.push({ file: path, status: 'M', isBinary: false, ...dirtyChange(`Subproject commit ${head}`), ...(group && { group }) });
  }
  return sortFiles(result);
}
