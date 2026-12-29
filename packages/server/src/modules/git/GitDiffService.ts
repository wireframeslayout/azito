import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { parseUnifiedDiff, type FileDiff } from './DiffParser';
import { stripTerminalArtifacts } from '../../shared/utils/stripTerminalArtifacts';
import { FileOpsError } from '../../shared/fs/fileOps';
import { isHostPathContained, pathApiFor } from '../../shared/os/hostPath';
import type { CommandResult } from '../../shared/exec/commandSpec';
import { runGit } from './runGit';
import { normalizeGitPath, resolveGitPath, type GitTransport } from './gitPath';
import { parseNumstat, parseStatus } from './parseStat';
import { FILTER_CONFIG_PATTERN, filterOverrideArgs } from './filterOverrides';
import type { IServerTransport } from '../servers/transport/ServerTransport';

import { SAFE_BRANCH_PATTERN, assertNotOptionLike } from './assertSafeGitArgs';
export { SAFE_BRANCH_PATTERN as SAFE_BRANCH };
export const SAFE_HASH = /^[0-9a-f]{7,40}$/;

const MAX_DIFF_SIZE = 1_000_000;
const MAX_UNTRACKED_FILES = 50;
const MAX_UNTRACKED_FILE_SIZE = 100_000;

const STAT_TIMEOUT_MS = 10_000;
/**
 * Screen reads take no optional lock, do not refresh the index, start repository programs, or fetch missing objects. The
 * repository's filters are handled separately (`filterOverrideArgs`) so a standard Git LFS filter keeps working.
 */
const READ_GIT_CONFIG = [
  '--no-optional-locks',
  ...['core.quotepath=false', 'diff.relative=false', 'diff.autoRefreshIndex=false', 'core.fsmonitor=false', 'protocol.allow=never',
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

type ReadGit = (...args: string[]) => Promise<CommandResult>;
interface ProtectedGit {
  git: ReadGit;
  loadFilterOverrides(): Promise<void>;
}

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
  return result.exitCode === 0 ? stripTerminalArtifacts(result.stdout).trim() || 'HEAD' : 'HEAD';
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
    if (xy === '??') entries.set(file, { staged: false, unstaged: false, untracked: true });
    else {
      entries.set(file, { staged: xy[0] !== ' ', unstaged: xy[1] !== ' ', untracked: false });
      if (/[RC]/.test(xy)) i++;
    }
  }
  return entries;
}

function gitmodulesPaths(output: string): Set<string> {
  const paths = new Set<string>();
  for (const entry of output.split('\0')) {
    if (!entry) continue;
    const split = entry.indexOf('\n');
    if (split >= 0) paths.add(entry.slice(split + 1));
  }
  return paths;
}

function gitlinkPaths(output: string): Map<string, string> {
  const links = new Map<string, string>();
  for (const entry of output.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const [mode, hash] = entry.slice(0, tab).split(' ');
    if (mode === '160000' && hash && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) links.set(entry.slice(tab + 1), hash);
  }
  return links;
}

export class GitDiffService {
  constructor(private readonly transportFactory: TransportFactory) {}

  private readGit(transport: GitTransport, dirPath: string, timeoutMs?: number): ProtectedGit {
    let readOverrides: string[] = [];
    const invoke = (...args: string[]): Promise<CommandResult> =>
      runGit(transport, undefined, [...READ_GIT_CONFIG, ...readOverrides, '-C', dirPath, ...args], {
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        env: READ_GIT_ENV,
        dropEnv: READ_GIT_DROPPED_ENV,
      });
    let filterLoad: Promise<void> | undefined;
    return {
      git: invoke,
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

  async getCommits(srv: ServerConfig, requestedDirPath: string, base?: string): Promise<GitCommit[]> {
    if (base && !SAFE_BRANCH_PATTERN.test(base)) throw new Error(`Invalid base branch: ${base}`);
    if (base) assertNotOptionLike(base, 'base branch');
    const transport = this.transportFactory.getTransport(srv);
    const dirPath = await resolveGitPath(transport, requestedDirPath);

    const { git, loadFilterOverrides } = this.readGit(transport, dirPath);
    await loadFilterOverrides();
    const range = base ? [`${base}..HEAD`] : ['-50', 'HEAD'];
    const FIELD_SEP = '<<>>';
    const RECORD_SEP = '<<||>>';
    const fmt = `%H${FIELD_SEP}%h${FIELD_SEP}%an${FIELD_SEP}%aI${FIELD_SEP}%s${RECORD_SEP}`;
    const result = await git('log', '--no-show-signature', '--submodule=short', `--pretty=format:${fmt}`, ...range);
    assertGitSucceeded(result, 'git log');

    const raw = stripTerminalArtifacts(result.stdout);
    return raw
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
    const { git, loadFilterOverrides } = this.readGit(transport, dirPath, STAT_TIMEOUT_MS);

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
    const { untracked, changed } = parseStatus(status.stdout);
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
    return { problem: null, branch, files: tracked.files - unconfirmed.length + untracked, additions, deletions, untracked };
  }

  /**
   * The directory is resolved once here (a leading `~` against the host's home); git and the file operations below get the
   * same resolved value.
   */
  async getDiff(srv: ServerConfig, requestedDirPath: string, base: string, commit?: string, options?: GetDiffOptions): Promise<GitDiffResult> {
    const transport = this.transportFactory.getTransport(srv);
    const dirPath = await resolveGitPath(transport, requestedDirPath);
    const scope = options?.scope;
    if (scope === 'commit' && !commit) throw new Error('commit hash is required for commit scope');
    if (scope === 'base' && !base) throw new Error('base branch is required for base scope');
    if ((scope === 'base' || scope === undefined) && base && !SAFE_BRANCH_PATTERN.test(base)) throw new Error(`Invalid base branch: ${base}`);
    if ((scope === 'base' || scope === undefined) && base) assertNotOptionLike(base, 'base branch');
    if ((scope === 'commit' || scope === undefined) && commit && !SAFE_HASH.test(commit)) throw new Error(`Invalid commit hash: ${commit}`);
    const { git, loadFilterOverrides } = this.readGit(transport, dirPath);
    await loadFilterOverrides();

    const statusCheck = await git('status', '--porcelain', '-z', '-uall', '--ignore-submodules=dirty');
    assertGitSucceeded(statusCheck, 'git status');

    if (scope === 'uncommitted') {
      return this.withDirtySubmodules(transport, dirPath, git, await this.getUncommittedDiff(transport, dirPath, git, statusCheck));
    }

    if (scope === 'base') {
      const includeUncommitted = options?.includeUncommitted !== false;
      const result = await this.getBaseDiff(dirPath, base, includeUncommitted, git);
      return includeUncommitted ? this.withDirtySubmodules(transport, dirPath, git, result) : result;
    }

    if (scope === 'commit') {
      return this.getCommitDiff(dirPath, commit!, git);
    }

    // Backward-compatible: no scope specified
    if (commit) {
      return this.getCommitDiff(dirPath, commit, git);
    }

    const result = await this.getLegacyDiff(dirPath, base, git);
    return !base ? this.withDirtySubmodules(transport, dirPath, git, result) : result;
  }

  private async getCommitDiff(dirPath: string, commit: string, git: ReadGit): Promise<GitDiffResult> {
    if (!SAFE_HASH.test(commit)) throw new Error(`Invalid commit hash: ${commit}`);

    const diffResult = await git('show', '--format=', '--unified=3', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', commit);
    assertGitSucceeded(diffResult, 'git diff');

    const rawDiff = stripTerminalArtifacts(diffResult.stdout);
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

    const rawDiff = stripTerminalArtifacts(diffResult.stdout);
    const { files, truncated } = this.parseDiffWithTruncation(rawDiff);
    return { baseBranch: base || 'HEAD', headBranch, files, truncated };
  }

  private async getUncommittedDiff(transport: ReturnType<TransportFactory['getTransport']>, dirPath: string, git: ReadGit, statusResult: CommandResult): Promise<GitDiffResult> {
    // The status preflight is reused; diff and branch reads can run in parallel.
    const [diffResult, headResult] = await Promise.all([
      git('diff', '--unified=3', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', 'HEAD'),
      git('rev-parse', '--abbrev-ref', 'HEAD'),
    ]);

    const headBranch = headBranchOf(headResult);

    // Parse the combined diff
    assertGitSucceeded(diffResult, 'git diff');

    const rawDiff = stripTerminalArtifacts(diffResult.stdout);
    let { files, truncated } = this.parseDiffWithTruncation(rawDiff);

    // Assign groups to tracked files
    const statusEntries = parsePorcelainEntries(statusResult.stdout);
    files = files.map((f) => {
      const state = statusEntries.get(f.file);
      return { ...f, group: state?.staged && !state.unstaged ? 'staged' : 'unstaged' };
    });

    // Parse untracked files from porcelain status
    const untrackedPaths = [...statusEntries].filter(([, state]) => state.untracked).map(([file]) => file);

    // Synthesize diffs for untracked files (with limits)
    if (untrackedPaths.length > MAX_UNTRACKED_FILES) {
      truncated = true;
    }

    const pathsToProcess = untrackedPaths.slice(0, MAX_UNTRACKED_FILES);
    const untrackedResults: (FileDiff | null)[] = [];
    for (const filePath of pathsToProcess) {
      untrackedResults.push(await this.synthesizeUntrackedDiff(transport, dirPath, filePath));
    }

    for (const uf of untrackedResults) {
      if (uf) files.push(uf);
      else truncated = true;
    }

    // Sort: staged first, then unstaged, then untracked
    const groupOrder = { staged: 0, unstaged: 1, untracked: 2 };
    files.sort((a, b) => (groupOrder[a.group ?? 'unstaged'] ?? 1) - (groupOrder[b.group ?? 'unstaged'] ?? 1));

    return { baseBranch: 'HEAD', headBranch, files, truncated };
  }

  private async withDirtySubmodules(
    transport: ReturnType<TransportFactory['getTransport']>, dirPath: string, git: ReadGit, result: GitDiffResult,
  ): Promise<GitDiffResult> {
    const ops = transport.files();
    const api = pathApiFor(ops.platform);
    const rootResult = await git('rev-parse', '--show-toplevel');
    if (rootResult.exitCode !== 0) {
      console.warn(`Could not inspect dirty submodules in ${dirPath}: ${rootResult.stderr.trim() || `exit ${rootResult.exitCode}`}`);
      return result;
    }
    const root = normalizeGitPath(ops.platform, rootResult.stdout);
    const prefixResult = await git('rev-parse', '--show-prefix');
    if (prefixResult.exitCode !== 0) {
      console.warn(`Could not inspect submodule paths in ${dirPath}: ${prefixResult.stderr.trim() || `exit ${prefixResult.exitCode}`}`);
      return result;
    }
    const prefix = prefixResult.stdout.trim().replace(/\/$/, '');
    const rootGit = this.readGit(transport, root);
    await rootGit.loadFilterOverrides();
    try {
      if ((await ops.stat(api.join(root, '.gitmodules'), { followLinks: false }))?.kind !== 'file') return result;
    } catch (err) {
      console.warn(`Could not inspect .gitmodules in ${dirPath}: ${err instanceof Error ? err.message : String(err)}`);
      return result;
    }
    const modulesResult = await rootGit.git('config', '--no-includes', '--null', '--file', api.join(root, '.gitmodules'), '--get-regexp', '^submodule\\..*\\.path$');
    if (modulesResult.exitCode === 1) return result;
    if (modulesResult.exitCode !== 0) {
      console.warn(`Could not inspect .gitmodules in ${dirPath}: ${modulesResult.stderr.trim() || `exit ${modulesResult.exitCode}`}`);
      return result;
    }
    const indexedResult = await rootGit.git('ls-files', '--stage', '-z');
    if (indexedResult.exitCode !== 0) {
      console.warn(`Could not inspect gitlinks in ${dirPath}: ${indexedResult.stderr.trim() || `exit ${indexedResult.exitCode}`}`);
      return result;
    }
    const modules = gitmodulesPaths(modulesResult.stdout);
    const links = gitlinkPaths(indexedResult.stdout);
    const candidates = [...links].filter(([relative]) => modules.has(relative));
    if (candidates.length > 50) result.truncated = true;
    for (const [relative, indexHash] of candidates.slice(0, 50)) {
      const segments = relative.split('/');
      if (!relative || api.isAbsolute(relative) || segments.some((part) => !part || part === '.' || part === '..')) continue;
      if (prefix && relative !== prefix && !relative.startsWith(`${prefix}/`)) continue;
      const displayPath = prefix ? relative.slice(prefix.length).replace(/^\//, '') : relative;
      const childPath = api.join(root, ...segments);
      let safe = true;
      try {
        for (let i = 1; i <= segments.length; i++) {
          const component = api.join(root, ...segments.slice(0, i));
          const stat = await ops.stat(component, { followLinks: false });
          if (!stat || stat.kind === 'symlink' || (i < segments.length && stat.kind !== 'directory')) { safe = false; break; }
        }
      } catch (err) {
        console.warn(`Could not inspect submodule ${relative}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      if (!safe) continue;
      try {
        const [realRoot, realChild] = await Promise.all([ops.realpath(root), ops.realpath(childPath)]);
        if (!isHostPathContained(ops.platform, { target: realChild, allowedRoot: realRoot })) continue;
      } catch (err) {
        console.warn(`Could not inspect submodule ${relative}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      const child = this.readGit(transport, childPath, STAT_TIMEOUT_MS);
      try {
        await child.loadFilterOverrides();
        const inside = await child.git('rev-parse', '--is-inside-work-tree');
        if (inside.exitCode !== 0) throw new Error(inside.stderr.trim() || `exit ${inside.exitCode}`);
        if (inside.stdout.trim() !== 'true') continue;
        const prefix = await child.git('rev-parse', '--show-prefix');
        assertGitSucceeded(prefix, 'git rev-parse');
        if (prefix.stdout.trim() !== '') continue;
        const status = await child.git('status', '--porcelain', '-z', '-uall', '--ignore-submodules=dirty');
        assertGitSucceeded(status, 'git status');
        const hasTrackedChanges = [...parsePorcelainEntries(status.stdout).values()].some((state) => !state.untracked && (state.staged || state.unstaged));
        if (!hasTrackedChanges) continue;
        const childHead = await child.git('rev-parse', '--verify', 'HEAD');
        assertGitSucceeded(childHead, 'git rev-parse');
        const currentHash = childHead.stdout.trim();
        const existing = result.files.find((file) => file.file === displayPath);
        if (existing) {
          existing.hunks = existing.hunks.map((hunk) => ({
            ...hunk,
            lines: hunk.lines.map((line) => line.type === 'add' && line.content.startsWith('Subproject commit ')
              ? { ...line, content: `${line.content}-dirty` } : line),
          }));
          if (existing.hunks.some((hunk) => hunk.lines.some((line) => line.type === 'add' && line.content.startsWith('Subproject commit ') && line.content.endsWith('-dirty')))) continue;
        }
        const oldLine = `Subproject commit ${indexHash}`;
        const newLine = `Subproject commit ${currentHash}-dirty`;
        if (!existing) {
          result.files.push({
            file: displayPath, status: 'M', additions: 1, deletions: 1, isBinary: false,
            group: 'unstaged',
            hunks: [{
              oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, header: '@@ -1 +1 @@',
              lines: [
                { type: 'del', content: oldLine, oldLine: 1, newLine: null },
                { type: 'add', content: newLine, oldLine: null, newLine: 1 },
              ],
            }],
          });
        } else if (!existing.hunks.some((hunk) => hunk.lines.some((line) => line.type === 'del' && line.content.startsWith('Subproject commit ')))) {
          console.warn(`Could not annotate dirty submodule ${displayPath}: the parent diff had no subproject commit line`);
        }
      } catch (err) {
        console.warn(`Could not inspect submodule ${relative}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return result;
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
    const content = stripTerminalArtifacts(data.toString('utf-8'));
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

  private async getBaseDiff(dirPath: string, base: string, includeUncommitted: boolean, git: ReadGit): Promise<GitDiffResult> {
    if (!base) throw new Error('base branch is required for base scope');
    if (!SAFE_BRANCH_PATTERN.test(base)) throw new Error(`Invalid base branch: ${base}`);
    assertNotOptionLike(base, 'base branch');
    const headResult = await git('rev-parse', '--abbrev-ref', 'HEAD');
    const headBranch = headBranchOf(headResult);

    let diffRef: string;
    if (includeUncommitted) {
      // Resolve merge-base and diff against working tree
      const mergeBaseResult = await git('merge-base', base, 'HEAD');
      assertGitSucceeded(mergeBaseResult, 'git merge-base');
      diffRef = stripTerminalArtifacts(mergeBaseResult.stdout).trim();
    } else {
      diffRef = `${base}...HEAD`;
    }

    const diffResult = await git('diff', '--unified=3', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', diffRef);
    assertGitSucceeded(diffResult, 'git diff');

    const rawDiff = stripTerminalArtifacts(diffResult.stdout);
    const { files, truncated } = this.parseDiffWithTruncation(rawDiff);
    return { baseBranch: base, headBranch, files, truncated };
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
