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
  /** The checked-out commit of each submodule in which a tracked file was changed, by its path from the top of the repository. */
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
async function submodulePaths(git: ReadGit, modulesFile: string): Promise<string[]> {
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
 * told to pass over what was changed inside. Nothing outside the repository is read.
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
    const identity = await git('rev-parse', '--show-prefix', '--absolute-git-dir', 'HEAD');
    // Not checked out, or without a commit.
    if (identity.exitCode !== 0) return null;
    const [prefix, gitDir, head] = identity.stdout.split(/\r?\n/);
    // A folder that is no repository of its own is found to be a part of the parent.
    if (prefix !== '') return null;
    const realGitDir = await ops.realpath(normalizeGitPath(ops.platform, gitDir));
    if (![commonDir, realChild].some((allowedRoot) => isHostPathContained(ops.platform, { target: realGitDir, allowedRoot }))) return null;
    await loadFilterOverrides();
    return (await output(git('status', '--porcelain', '-uno', '--ignore-submodules=dirty'))) === '' ? null : head;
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

/**
 * Says of each submodule with changes inside that it is `-dirty`, as git does: on the new side of the change of its commit
 * that is in the diff already, else as a change of its own. `group`: the one such a change belongs to, where files have one.
 */
export function withDirtySubmodules(files: readonly FileDiff[], heads: ReadonlyMap<string, string>, group?: FileDiff['group']): FileDiff[] {
  const marked = new Set<string>();
  const result = files.map((file): FileDiff => {
    const head = heads.get(file.file);
    const line = `Subproject commit ${head}`;
    if (head === undefined || !file.hunks.some((hunk) => hunk.lines.some(({ type, content }) => type === 'add' && content === line))) return file;
    marked.add(file.file);
    const hunks = file.hunks.map((hunk) => ({
      ...hunk, lines: hunk.lines.map((shown) => (shown.type === 'add' && shown.content === line ? { ...shown, content: `${line}-dirty` } : shown)),
    }));
    return { ...file, hunks, ...(group && { group }) };
  });
  for (const [path, head] of heads) {
    if (marked.has(path)) continue;
    const content = `Subproject commit ${head}`;
    result.push({
      file: path, status: 'M', additions: 1, deletions: 1, isBinary: false, ...(group && { group }),
      hunks: [{
        oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, header: '@@ -1 +1 @@',
        lines: [{ type: 'del', content, oldLine: 1, newLine: null }, { type: 'add', content: `${content}-dirty`, oldLine: null, newLine: 1 }],
      }],
    });
  }
  return sortFiles(result);
}
