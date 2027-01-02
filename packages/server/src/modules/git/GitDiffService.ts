import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { parseUnifiedDiff, type FileDiff } from './DiffParser';
import { FileOpsError } from '../../shared/fs/fileOps';
import { pathApiFor } from '../../shared/os/hostPath';
import type { CommandResult } from '../../shared/exec/commandSpec';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import { runGit } from './runGit';
import { headMark, trackedSince, type HeadMark } from './trackedEver';
import { containsTaskWorktreeStatusPath, createTaskWorktreeStatusPathMatcher, normalizeGitPath, resolveGitPath, taskIdOfWorktreePath, type GitTransport } from './gitPath';
import { parseWorktreePorcelain } from './parseWorktreePorcelain';
import { parseNumstat, parseStatus } from './parseStat';
import { FILTER_CONFIG_PATTERN, filterOverrideArgs } from './filterOverrides';
import { findDirtySubmodules, sortFiles, withDirtySubmodules, type ProtectedGit, type ReadGit } from './dirtySubmodules';

import { readTreeState, treeChangesSince, type TreeChanges, type TreeGit, type TreeReader, type TreeState } from './readTreeState';
import { raceDeadline } from '../../shared/fs/deadline';

import { SAFE_BRANCH_PATTERN, assertNotOptionLike } from './assertSafeGitArgs';
export { SAFE_BRANCH_PATTERN as SAFE_BRANCH };
export const SAFE_HASH = /^[0-9a-f]{7,40}$/;

const MAX_DIFF_SIZE = 1_000_000;
const MAX_UNTRACKED_FILES = 50;
const MAX_UNTRACKED_FILE_SIZE = 100_000;

const STAT_TIMEOUT_MS = 10_000;
/** For all of one read of a working tree. */
const TREE_BUDGET_MS = 60_000;
const TREE_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
/**
 * Screen reads take no optional lock, do not refresh the index, start repository programs, or fetch missing objects. The
 * repository's filters are handled separately (`filterOverrideArgs`) so a standard Git LFS filter keeps working.
 */
const READ_GIT_CONFIG = [
  '--no-optional-locks',
  ...['core.quotepath=false', 'diff.relative=false', 'diff.autoRefreshIndex=false', 'core.fsmonitor=false', 'protocol.allow=never',
    // What the parsers read must not depend on how the user likes it shown.
    'diff.noprefix=false', 'diff.mnemonicPrefix=false', 'diff.srcPrefix=a/', 'diff.dstPrefix=b/', 'diff.renames=true', 'diff.orderFile=/dev/null',
    'color.ui=false', 'color.diff=false', 'log.showRoot=true', 'i18n.logOutputEncoding=utf-8',
    ...['file', 'ssh', 'http', 'https', 'git', 'ext'].map((protocol) => `protocol.${protocol}.allow=never`),
  ].flatMap((setting) => ['-c', setting]),
];
/**
 * An inherited `GIT_ALLOW_PROTOCOL` would override the `protocol.*` settings: the empty list allows none. In the C locale
 * the pattern read from the configuration matches a name of any bytes; in a UTF-8 one it passes over a name that is not.
 */
const READ_GIT_ENV = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', LC_ALL: 'C' };
/** With `GIT_CONFIG` inherited, `git config` would list that file instead of what the read commands obey. */
const READ_GIT_DROPPED_ENV = ['GIT_CONFIG'];

export type GitStat =
  | { problem: 'gone' | 'not_git' | 'base_missing' }
  | {
    problem: null;
    /** Null: detached HEAD. */
    branch: string | null;
    /** Changed files, the untracked ones included. */
    files: number;
    additions: number;
    deletions: number;
    untracked: number;
  };

export type DiffScope = 'uncommitted' | 'base' | 'commit';

export interface GitDiffResult {
  baseBranch: string;
  headBranch: string;
  files: FileDiff[];
  truncated: boolean;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GetDiffOptions {
  scope?: DiffScope;
  includeUncommitted?: boolean;
  /** With `scope: 'base'` and the working tree: the files git does not track yet too. */
  untracked?: boolean;
  /** The folder is beside the project's working folder: a working tree, or a folder of one. */
  worktree?: boolean;
}

const WORKTREE_PROBLEMS = {
  /** The folder is gone, or git lists it as a working tree and it is one no longer. */
  worktree_gone: 'The working tree was removed',
  /** A folder under the repository that holds nothing git tracks: what is left of a removed tree, or a new folder. */
  worktree_unverified: 'Nothing git tracks is in this folder',
};

/** A place that was said to be a working tree, or a folder of one, and cannot be read as that. */
export class WorktreeError extends Error {
  constructor(readonly code: keyof typeof WORKTREE_PROBLEMS) {
    super(WORKTREE_PROBLEMS[code]);
    this.name = 'WorktreeError';
  }
}

/** Throws with git's own message (or the exit code when it said nothing) when a git command exited non-zero. */
function assertGitSucceeded(result: CommandResult, what: string): void {
  if (result.exitCode !== 0) {
    throw new Error(`${what} failed: ${result.stderr.trim() || `exit ${result.exitCode}`}`);
  }
}

/** The folder git is to be run in, or null when it is not there (any more). */
async function existingDirectory(transport: GitTransport & Pick<IServerTransport, 'files'>, requested: string): Promise<string | null> {
  try {
    const dirPath = await resolveGitPath(transport, requested);
    const stat = await transport.files().stat(dirPath, { followLinks: true });
    return stat?.kind === 'directory' ? dirPath : null;
  } catch (err) {
    if (err instanceof FileOpsError && err.code === 'NOT_FOUND') return null;
    throw err;
  }
}

/** The checked-out branch name from `rev-parse --abbrev-ref HEAD`; 'HEAD' when git cannot say (detached, no commits). */
function headBranchOf(result: CommandResult): string {
  return result.exitCode === 0 ? result.stdout.trim() || 'HEAD' : 'HEAD';
}

interface PorcelainState { staged: boolean; unstaged: boolean; untracked: boolean }
function parsePorcelainEntries(output: string): Map<string, PorcelainState> {
  const tokens = output.split('\0');
  const entries = new Map<string, PorcelainState>();
  for (let i = 0; i < tokens.length; i++) {
    const item = tokens[i];
    if (item.length < 4) continue;
    const xy = item.slice(0, 2);
    const file = item.slice(3);
    if (xy === '??') entries.set(file, { staged: entries.get(file)?.staged ?? false, unstaged: false, untracked: true });
    else {
      entries.set(file, { staged: xy[0] !== ' ', unstaged: xy[1] !== ' ', untracked: false });
      if (/[RC]/.test(xy)) i++;
    }
  }
  return entries;
}

export class GitDiffService {
  constructor(private readonly transportFactory: TransportFactory, private readonly treeBudgetMs = TREE_BUDGET_MS) {}

  private readGit(transport: GitTransport, dirPath: string, timeoutMs?: () => number, maxOutputBytes?: number): TreeGit {
    let readOverrides: string[] = [];
    const run = (args: string[], stdin?: string): Promise<CommandResult> =>
      runGit(transport, undefined, [...READ_GIT_CONFIG, ...readOverrides, '-C', dirPath, ...args], {
        ...(timeoutMs === undefined ? {} : { timeoutMs: timeoutMs() }),
        ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }),
        ...(stdin === undefined ? {} : { stdin }),
        env: READ_GIT_ENV,
        dropEnv: READ_GIT_DROPPED_ENV,
      });
    const invoke = (...args: string[]): Promise<CommandResult> => run(args);
    let filterLoad: Promise<void> | undefined;
    return {
      git: invoke,
      input: (stdin, ...args) => run(args, stdin),
      loadFilterOverrides: () => {
        filterLoad ??= (async () => {
          const filters = await invoke('config', '--null', '--get-regexp', FILTER_CONFIG_PATTERN);
          if (filters.exitCode !== 1) {
            assertGitSucceeded(filters, 'git config');
            readOverrides = filterOverrideArgs(filters.stdout);
          }
        })();
        return filterLoad;
      },
    };
  }

  /**
   * How many entries of that working tree differ, those with changes inside a submodule included, read without starting the
   * programs its configuration names. Null when some submodule could not be looked into.
   */
  async countChanges(srv: ServerConfig, dirPath: string): Promise<number | null> {
    const transport = this.transportFactory.getTransport(srv);
    const { git, loadFilterOverrides } = this.readGit(transport, dirPath, () => STAT_TIMEOUT_MS);
    await loadFilterOverrides();
    const status = await git('status', '--porcelain', '-z', '-unormal', '--ignore-submodules=dirty');
    assertGitSucceeded(status, 'git status');
    const { heads, complete } = await this.dirtySubmodules(transport, dirPath);
    const top = await git('rev-parse', '--show-toplevel');
    assertGitSucceeded(top, 'git rev-parse');
    const root = normalizeGitPath(transport.files().platform, top.stdout);
    const worktrees = await this.taskWorktreePaths(transport, git);
    const platform = transport.files().platform;
    const isTaskWorktreePath = createTaskWorktreeStatusPathMatcher(platform, root, worktrees);
    const reported = [...parsePorcelainEntries(status.stdout)].filter(([path, state]) =>
      !state.untracked || !isTaskWorktreePath(path));
    // `-unormal` represents an untracked parent directory with one row. If that row contains a registered task worktree,
    // look through only that directory so user files beside the worktree still count.
    const entries: Array<[string, PorcelainState]> = [];
    for (const [path, state] of reported) {
      if (!state.untracked || !containsTaskWorktreeStatusPath(platform, root, path, worktrees)) {
        entries.push([path, state]);
        continue;
      }
      const expanded = await git('status', '--porcelain', '-z', '-uall', '--ignore-submodules=dirty', '--', `:(top,literal)${path}`);
      assertGitSucceeded(expanded, 'git status');
      const leftovers = [...parsePorcelainEntries(expanded.stdout)].some(([child, childState]) =>
        childState.untracked && !isTaskWorktreePath(child));
      if (leftovers) entries.push([path, state]);
    }
    return complete ? new Set([...entries.map(([path]) => path), ...heads.keys()]).size : null;
  }

  private dirtySubmodules(transport: ReturnType<TransportFactory['getTransport']>, dirPath: string) {
    return findDirtySubmodules({ ops: transport.files(), dirPath, gitFor: (path, timeoutMs) => this.readGit(transport, path, timeoutMs) });
  }

  private async taskWorktreePaths(transport: ReturnType<TransportFactory['getTransport']>, git: ReadGit): Promise<string[]> {
    const listed = await git('worktree', 'list', '--porcelain');
    assertGitSucceeded(listed, 'git worktree list');
    return parseWorktreePorcelain(listed.stdout, transport.files().platform)
      .filter((entry) => !entry.prunable && taskIdOfWorktreePath(transport.files().platform, entry.path) !== null)
      .map((entry) => entry.path);
  }

  /**
   * A place beside the project's working folder: the top of a working tree, or a folder of one that holds tracked files.
   * Anything else under a repository is not read as that repository.
   */
  private async assertWorktreePlace(transport: ReturnType<TransportFactory['getTransport']>, requestedDirPath: string): Promise<string[] | undefined> {
    const dirPath = await existingDirectory(transport, requestedDirPath);
    if (dirPath === null) throw new WorktreeError('worktree_gone');
    const { git } = this.readGit(transport, dirPath);
    const prefixed = await git('rev-parse', '--show-prefix');
    assertGitSucceeded(prefixed, 'git rev-parse');
    const prefix = prefixed.stdout.replace(/\r?\n$/, '');
    if (prefix === '') return undefined;

    const ops = transport.files();
    const listed = await git('worktree', 'list', '--porcelain');
    assertGitSucceeded(listed, 'git worktree list');
    const real = await ops.realpath(dirPath);
    const api = pathApiFor(ops.platform);
    const listedWorktrees = parseWorktreePorcelain(listed.stdout, ops.platform);
    if (listedWorktrees.some((entry) => api.relative(entry.path, real) === '')) {
      throw new WorktreeError('worktree_gone');
    }

    const top = await git('rev-parse', '--show-toplevel');
    assertGitSucceeded(top, 'git rev-parse');
    const tracked = await this.readGit(transport, normalizeGitPath(ops.platform, top.stdout)).git('ls-files', '-s', '-z', '--', `:(literal)${prefix}`);
    assertGitSucceeded(tracked, 'git ls-files');
    // A working tree recorded by mistake is one entry of mode 160000: nothing of the folder itself is tracked by it.
    if (!tracked.stdout.split('\0').some((entry) => entry !== '' && !entry.startsWith('160000 '))) throw new WorktreeError('worktree_unverified');
    return listedWorktrees.map((entry) => entry.path).filter((path) => taskIdOfWorktreePath(ops.platform, path) !== null);
  }

  async getCommits(srv: ServerConfig, requestedDirPath: string, base?: string, { worktree }: { worktree?: boolean } = {}): Promise<GitCommit[]> {
    if (base && !SAFE_BRANCH_PATTERN.test(base)) throw new Error(`Invalid base branch: ${base}`);
    if (base) assertNotOptionLike(base, 'base branch');
    const transport = this.transportFactory.getTransport(srv);
    if (worktree) await this.assertWorktreePlace(transport, requestedDirPath);
    const dirPath = await resolveGitPath(transport, requestedDirPath);

    const { git, loadFilterOverrides } = this.readGit(transport, dirPath);
    await loadFilterOverrides();
    const range = base ? [`${base}..HEAD`] : ['-50', 'HEAD'];
    const FIELD_SEP = '<<>>';
    const RECORD_SEP = '<<||>>';
    const fmt = `%H${FIELD_SEP}%h${FIELD_SEP}%an${FIELD_SEP}%aI${FIELD_SEP}%s${RECORD_SEP}`;
    const result = await git('log', '--no-show-signature', '--submodule=short', `--pretty=format:${fmt}`, ...range);
    assertGitSucceeded(result, 'git log');

    return result.stdout
      .split(RECORD_SEP)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(FIELD_SEP);
        const [hash, shortHash, author, date] = parts;
        const subject = parts.slice(4).join(FIELD_SEP);
        return { hash, shortHash, author, date, subject };
      });
  }

  /**
   * Counts of the changes in a folder, without their text or names: against the merge-base with `base` (uncommitted changes
   * included), or against HEAD when `base` is null. Read-only. Anything git could not answer in full (the time limit, the
   * output limit) is thrown, never counted in part. With `worktree`, the folder has to be the top of its working tree: what
   * is left of a removed worktree inside another repository is `gone`, not counted as that repository.
   */
  async getStat(srv: ServerConfig, requestedDirPath: string, base: string | null, { worktree }: { worktree: boolean }): Promise<GitStat> {
    if (base !== null) {
      if (!SAFE_BRANCH_PATTERN.test(base)) throw new Error(`Invalid base branch: ${base}`);
      assertNotOptionLike(base, 'base branch');
    }
    const transport = this.transportFactory.getTransport(srv);
    const dirPath = await existingDirectory(transport, requestedDirPath);
    if (dirPath === null) return { problem: 'gone' };
    const { git, loadFilterOverrides } = this.readGit(transport, dirPath, () => STAT_TIMEOUT_MS);

    const inside = await git('rev-parse', '--is-inside-work-tree');
    if (inside.exitCode !== 0 || inside.stdout.trim() !== 'true') return { problem: 'not_git' };
    if (worktree) {
      const prefix = await git('rev-parse', '--show-prefix');
      assertGitSucceeded(prefix, 'git rev-parse');
      if (prefix.stdout.trim() !== '') return { problem: 'gone' };
    }
    await loadFilterOverrides();

    // Exit 1 is the answer "HEAD is not on a branch".
    const head = await git('symbolic-ref', '--quiet', '--short', 'HEAD');
    if (head.exitCode !== 1) assertGitSucceeded(head, 'git symbolic-ref');
    const branch = head.exitCode === 0 ? head.stdout.trim() : null;

    let from = 'HEAD';
    if (base !== null) {
      const found = await git('rev-parse', '--verify', '--quiet', `${base}^{commit}`);
      if (found.exitCode === 1) return { problem: 'base_missing' };
      assertGitSucceeded(found, 'git rev-parse');
      const mergeBase = await git('merge-base', base, 'HEAD');
      assertGitSucceeded(mergeBase, 'git merge-base');
      from = mergeBase.stdout.trim();
    }

    const diff = await git('diff', '--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', from, '--');
    assertGitSucceeded(diff, 'git diff');
    const status = await git('status', '--porcelain', '-z', '-uall', '--ignore-submodules=dirty');
    assertGitSucceeded(status, 'git status');

    const tracked = parseNumstat(diff.stdout);
    const rootResult = await git('rev-parse', '--show-toplevel');
    assertGitSucceeded(rootResult, 'git rev-parse');
    const rootPath = normalizeGitPath(transport.files().platform, rootResult.stdout);
    const worktrees = await this.taskWorktreePaths(transport, git);
    const isTaskWorktreePath = createTaskWorktreeStatusPathMatcher(transport.files().platform, rootPath, worktrees);
    const statusSummary = parseStatus(status.stdout, (path) =>
      isTaskWorktreePath(path));
    const { untracked, changed } = statusSummary;
    let nestedRepositories = 0;
    for (const path of statusSummary.untrackedDirectories) {
      const directory = pathApiFor(transport.files().platform).join(rootPath, path);
      if (await transport.files().stat(pathApiFor(transport.files().platform).join(directory, '.git'), { followLinks: false })) nestedRepositories++;
    }
    // Without a refresh of the index, `diff` also lists a binary file of which only the time changed. A binary entry is
    // real when `status`, which compares the content, lists it, or when a commit since the merge-base changed it.
    let unconfirmed = tracked.binary.filter((path) => !changed.has(path));
    if (unconfirmed.length > 0 && from !== 'HEAD') {
      const committed = await git('diff', '--name-only', '-z', '--no-renames', '--submodule=short', from, 'HEAD', '--');
      assertGitSucceeded(committed, 'git diff');
      const names = new Set(committed.stdout.split('\0'));
      unconfirmed = unconfirmed.filter((path) => !names.has(path));
    }
    const { additions, deletions } = tracked;
    const untrackedCount = untracked + nestedRepositories;
    return { problem: null, branch, files: tracked.files - unconfirmed.length + untrackedCount, additions, deletions, untracked: untrackedCount };
  }

  async getTreeState(srv: ServerConfig, requestedDirPath: string, calledOff?: AbortSignal): Promise<TreeState> {
    return this.readTree(srv, requestedDirPath, calledOff, readTreeState);
  }

  /** What differs from `before` in that working tree; null when nothing does. */
  async getTreeChanges(srv: ServerConfig, requestedDirPath: string, before: TreeState, calledOff?: AbortSignal): Promise<TreeChanges | null> {
    return this.readTree(srv, requestedDirPath, calledOff, (reader) => treeChangesSince(reader, before));
  }

  /** Where the HEAD of that working tree stands, to be asked later what was tracked since. */
  async getHeadMark(srv: ServerConfig, requestedDirPath: string): Promise<HeadMark | null> {
    return this.readTree(srv, requestedDirPath, undefined, ({ root, gitFor }) => headMark(gitFor(root).git));
  }

  /** Of `paths`, those git tracks or has had in a commit since `mark`; all where that cannot be told. */
  async getTrackedSince(srv: ServerConfig, requestedDirPath: string, mark: HeadMark | null, paths: readonly string[]): Promise<Set<string>> {
    return this.readTree(srv, requestedDirPath, undefined, ({ root, gitFor }) => trackedSince(gitFor(root).git, mark, paths));
  }

  /**
   * One read of a working tree, within one time for all of it. The folder has to be the top of its working tree: what is left
   * of a removed one is not read as the repository around it.
   */
  private readTree<T>(
    srv: ServerConfig, requestedDirPath: string, calledOff: AbortSignal | undefined, read: (reader: TreeReader) => Promise<T>,
  ): Promise<T> {
    const end = Date.now() + this.treeBudgetMs;
    const checkTime = (): void => {
      calledOff?.throwIfAborted();
      if (Date.now() >= end) throw new Error('Reading the working tree ran past its time');
    };
    const work = async (): Promise<T> => {
      const transport = this.transportFactory.getTransport(srv);
      const root = await existingDirectory(transport, requestedDirPath);
      if (root === null) throw new Error('The working tree is not there');
      const gitFor = (path: string): TreeGit => this.readGit(transport, path, () => {
        checkTime();
        return end - Date.now();
      }, TREE_MAX_OUTPUT_BYTES);
      const prefix = await gitFor(root).git('rev-parse', '--show-prefix');
      assertGitSucceeded(prefix, 'git rev-parse');
      if (prefix.stdout.trim() !== '') throw new Error('The folder is not the top of a working tree');
      return read({ ops: transport.files(), root, gitFor, checkTime });
    };
    return raceDeadline(work(), end, 'Reading the working tree');
  }

  /**
   * The directory is resolved once here (a leading `~` against the host's home); git and the file operations below get the
   * same resolved value.
   */
  async getDiff(srv: ServerConfig, requestedDirPath: string, base: string, commit?: string, options?: GetDiffOptions): Promise<GitDiffResult> {
    const transport = this.transportFactory.getTransport(srv);
    const registeredWorktrees = options?.worktree ? await this.assertWorktreePlace(transport, requestedDirPath) : undefined;
    const dirPath = await resolveGitPath(transport, requestedDirPath);
    const scope = options?.scope;
    if (scope === 'commit' && !commit) throw new Error('commit hash is required for commit scope');
    if (scope === 'base' && !base) throw new Error('base branch is required for base scope');
    if ((scope === 'base' || scope === undefined) && base && !SAFE_BRANCH_PATTERN.test(base)) throw new Error(`Invalid base branch: ${base}`);
    if ((scope === 'base' || scope === undefined) && base) assertNotOptionLike(base, 'base branch');
    if ((scope === 'commit' || scope === undefined) && commit && !SAFE_HASH.test(commit)) throw new Error(`Invalid commit hash: ${commit}`);
    const { git, loadFilterOverrides } = this.readGit(transport, dirPath);
    await loadFilterOverrides();

    if (scope === 'uncommitted') {
      const statusCheck = await git('status', '--porcelain', '-z', '-uall', '--ignore-submodules=dirty');
      assertGitSucceeded(statusCheck, 'git status');
      return this.addDirtySubmodules(transport, dirPath, await this.getUncommittedDiff(transport, dirPath, git, statusCheck, registeredWorktrees), 'unstaged');
    }

    const gitDir = await git('rev-parse', '--git-dir');
    assertGitSucceeded(gitDir, 'git rev-parse');

    if (scope === 'base') {
      const includeUncommitted = options?.includeUncommitted !== false;
      const { result, includesWorktree } = await this.getBaseDiff(dirPath, base, includeUncommitted, git);
      if (!includesWorktree) return result;
      const marked = await this.addDirtySubmodules(transport, dirPath, result);
      return options?.untracked ? this.addUntracked(transport, dirPath, git, marked, registeredWorktrees) : marked;
    }

    if (scope === 'commit') {
      return this.getCommitDiff(dirPath, commit!, git);
    }

    // Backward-compatible: no scope specified
    if (commit) {
      return this.getCommitDiff(dirPath, commit, git);
    }

    const result = await this.getLegacyDiff(dirPath, base, git);
    return base ? result : this.addDirtySubmodules(transport, dirPath, result);
  }

  private async getCommitDiff(dirPath: string, commit: string, git: ReadGit): Promise<GitDiffResult> {
    if (!SAFE_HASH.test(commit)) throw new Error(`Invalid commit hash: ${commit}`);

    const diffResult = await git('show', '--format=', '--unified=3', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', commit);
    assertGitSucceeded(diffResult, 'git diff');

    const rawDiff = diffResult.stdout;
    const { files, truncated } = this.parseDiffWithTruncation(rawDiff);
    return { baseBranch: `${commit}^`, headBranch: commit.slice(0, 7), files, truncated };
  }

  private async getLegacyDiff(dirPath: string, base: string, git: ReadGit): Promise<GitDiffResult> {
    if (base && !SAFE_BRANCH_PATTERN.test(base)) throw new Error(`Invalid base branch: ${base}`);
    if (base) assertNotOptionLike(base, 'base branch');
    const headResult = await git('rev-parse', '--abbrev-ref', 'HEAD');
    const headBranch = headBranchOf(headResult);

    const diffRef = base ? `${base}...HEAD` : 'HEAD';
    const diffResult = await git('diff', '--unified=3', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', diffRef);
    assertGitSucceeded(diffResult, 'git diff');

    const rawDiff = diffResult.stdout;
    const { files, truncated } = this.parseDiffWithTruncation(rawDiff);
    return { baseBranch: base || 'HEAD', headBranch, files, truncated };
  }

  private async getUncommittedDiff(
    transport: ReturnType<TransportFactory['getTransport']>, dirPath: string, git: ReadGit, statusResult: CommandResult, worktrees?: readonly string[],
  ): Promise<GitDiffResult> {
    // The status preflight is reused; diff and branch reads can run in parallel.
    const [diffResult, headResult] = await Promise.all([
      git('diff', '--unified=3', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', 'HEAD'),
      git('rev-parse', '--abbrev-ref', 'HEAD'),
    ]);

    const headBranch = headBranchOf(headResult);

    // Parse the combined diff
    assertGitSucceeded(diffResult, 'git diff');

    const rawDiff = diffResult.stdout;
    let { files, truncated } = this.parseDiffWithTruncation(rawDiff);

    // Assign groups to tracked files
    const statusEntries = parsePorcelainEntries(statusResult.stdout);
    files = files.map((f) => {
      const state = statusEntries.get(f.file);
      return { ...f, group: state?.staged && !state.unstaged ? 'staged' : 'unstaged' };
    });

    const untracked = await this.untrackedDiffs(transport, dirPath, git, statusEntries, worktrees);
    files.push(...untracked.files);
    truncated ||= untracked.truncated;

    // Sort: staged first, then unstaged, then untracked
    return { baseBranch: 'HEAD', headBranch, files: sortFiles(files), truncated };
  }

  /** A diff of each untracked file, within the limits. Their paths are from the top of the repository, as git prints them. */
  private async untrackedDiffs(
    transport: ReturnType<TransportFactory['getTransport']>, dirPath: string, git: ReadGit, entries: Map<string, PorcelainState>, worktrees?: readonly string[],
  ): Promise<{ files: FileDiff[]; truncated: boolean }> {
    const platform = transport.files().platform;
    const top = await git('rev-parse', '--show-toplevel');
    assertGitSucceeded(top, 'git rev-parse');
    const root = normalizeGitPath(platform, top.stdout);
    const registered = worktrees ?? await this.taskWorktreePaths(transport, git);
    const isTaskWorktreePath = createTaskWorktreeStatusPathMatcher(platform, root, registered);
    const paths = [...entries].filter(([file, state]) => state.untracked
      && !isTaskWorktreePath(file)).map(([file]) => file);
    const files: FileDiff[] = [];
    let truncated = paths.length > MAX_UNTRACKED_FILES;
    if (paths.length === 0) return { files, truncated };
    for (const filePath of paths.slice(0, MAX_UNTRACKED_FILES)) {
      const diff = await this.synthesizeUntrackedDiff(transport, root, filePath);
      if (diff) files.push(diff);
      else truncated = true;
    }
    return { files, truncated };
  }

  private async addUntracked(
    transport: ReturnType<TransportFactory['getTransport']>, dirPath: string, git: ReadGit, result: GitDiffResult, worktrees?: readonly string[],
  ): Promise<GitDiffResult> {
    const status = await git('status', '--porcelain', '-z', '-uall', '--ignore-submodules=dirty');
    assertGitSucceeded(status, 'git status');
    const untracked = await this.untrackedDiffs(transport, dirPath, git, parsePorcelainEntries(status.stdout), worktrees);
    return { ...result, files: [...result.files, ...untracked.files], truncated: result.truncated || untracked.truncated };
  }

  /** For a diff against the working tree: the commands leave out what was changed inside a submodule. */
  private async addDirtySubmodules(
    transport: ReturnType<TransportFactory['getTransport']>, dirPath: string, result: GitDiffResult, group?: FileDiff['group'],
  ): Promise<GitDiffResult> {
    const { heads, complete } = await this.dirtySubmodules(transport, dirPath);
    return { ...result, files: heads.size > 0 ? withDirtySubmodules(result.files, heads, group) : result.files, truncated: result.truncated || !complete };
  }

  private async synthesizeUntrackedDiff(
    transport: ReturnType<TransportFactory['getTransport']>,
    dirPath: string,
    filePath: string,
  ): Promise<FileDiff | null> {
    const ops = transport.files();
    const target = pathApiFor(ops.platform).join(dirPath, filePath);

    // A path that is not a readable regular file (gone since `git status`, a directory) has no diff to show.
    const stat = await ops.stat(target);
    if (stat?.kind === 'directory') {
      const nestedGit = await ops.stat(pathApiFor(ops.platform).join(target, '.git'), { followLinks: false });
      return nestedGit === null ? null : { file: filePath, status: 'A', additions: 0, deletions: 0, hunks: [], isBinary: false, group: 'untracked' };
    }
    if (stat?.kind !== 'file') return null;
    if (stat.size > MAX_UNTRACKED_FILE_SIZE) {
      return { file: filePath, status: 'A', additions: 0, deletions: 0, hunks: [], isBinary: false, group: 'untracked' };
    }

    let data: Buffer;
    try {
      data = (await ops.read(target, { maxBytes: MAX_UNTRACKED_FILE_SIZE })).data;
    } catch (err) {
      if (err instanceof FileOpsError && (err.code === 'NOT_FOUND' || err.code === 'NOT_A_FILE' || err.code === 'TOO_LARGE')) return null;
      throw err;
    }

    // Binary: a NUL byte in the first 8KB.
    if (data.subarray(0, 8192).includes(0)) {
      return { file: filePath, status: 'A', additions: 0, deletions: 0, hunks: [], isBinary: true, group: 'untracked' };
    }

    // Synthesize the diff from the content
    const content = data.toString('utf-8');
    const lines = content.split('\n');
    // Remove trailing empty line from final newline
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

    const diffLines = lines.map((line, i) => ({
      type: 'add' as const,
      content: line,
      oldLine: null,
      newLine: i + 1,
    }));

    return {
      file: filePath,
      status: 'A',
      additions: diffLines.length,
      deletions: 0,
      hunks: diffLines.length > 0
        ? [{
            oldStart: 0,
            oldLines: 0,
            newStart: 1,
            newLines: diffLines.length,
            header: `@@ -0,0 +1,${diffLines.length} @@`,
            lines: diffLines,
          }]
        : [],
      isBinary: false,
      group: 'untracked',
    };
  }

  private async getBaseDiff(dirPath: string, base: string, includeUncommitted: boolean, git: ReadGit): Promise<{ result: GitDiffResult; includesWorktree: boolean }> {
    if (!base) throw new Error('base branch is required for base scope');
    if (!SAFE_BRANCH_PATTERN.test(base)) throw new Error(`Invalid base branch: ${base}`);
    assertNotOptionLike(base, 'base branch');
    const headResult = await git('rev-parse', '--abbrev-ref', 'HEAD');
    const headBranch = headBranchOf(headResult);

    let diffRef: string;
    let includesWorktree = includeUncommitted;
    if (includeUncommitted) {
      const inside = await git('rev-parse', '--is-inside-work-tree');
      assertGitSucceeded(inside, 'git rev-parse');
      includesWorktree = inside.stdout.trim() === 'true';
    }
    if (includesWorktree) {
      // Resolve merge-base and diff against working tree
      const mergeBaseResult = await git('merge-base', base, 'HEAD');
      assertGitSucceeded(mergeBaseResult, 'git merge-base');
      diffRef = mergeBaseResult.stdout.trim();
    } else {
      diffRef = `${base}...HEAD`;
    }

    const diffResult = await git('diff', '--unified=3', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', diffRef);
    assertGitSucceeded(diffResult, 'git diff');

    const rawDiff = diffResult.stdout;
    const { files, truncated } = this.parseDiffWithTruncation(rawDiff);
    return { result: { baseBranch: base, headBranch, files, truncated }, includesWorktree };
  }

  private parseDiffWithTruncation(rawDiff: string): { files: FileDiff[]; truncated: boolean } {
    let truncated = false;
    let files = parseUnifiedDiff(rawDiff);

    if (rawDiff.length > MAX_DIFF_SIZE) {
      truncated = true;
      files = files.map((f) => {
        const totalLines = f.hunks.reduce((sum, h) => sum + h.lines.length, 0);
        if (totalLines > 500) {
          return { ...f, hunks: f.hunks.slice(0, 3) };
        }
        return f;
      });
    }

    return { files, truncated };
  }
}
