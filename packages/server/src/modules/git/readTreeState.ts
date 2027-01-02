import { createHash } from 'node:crypto';
import type { FileStat, IFileOps } from '../../shared/fs/fileOps';
import { isHostPathContained, pathApiFor } from '../../shared/os/hostPath';
import type { CommandResult } from '../../shared/exec/commandSpec';
import { submodulePaths, type ProtectedGit } from './dirtySubmodules';
import { normalizeGitPath } from './gitPath';
import { unquoteGitPath, type GitName } from './unquoteGitPath';

/** More changed and new files than this are not looked through: the state counts as unreadable. */
export const MAX_TREE_ENTRIES = 10_000;
/** Submodules and nested repositories that are looked into. */
const MAX_REPOSITORIES = 50;
/** A larger file is told apart by its size and times, not read. */
const MAX_HASHED_BYTES = 64 * 1024 * 1024;
/** Git writes a name it cannot print as it is in quotes, so that no byte of it is lost on the way. */
const QUOTED = ['-c', 'core.quotepath=true'];
const FLAGS_ENTRY = '（assume-unchanged / skip-worktree の印）';

/** Where a working tree stands. Holds names and fingerprints, never the content of a file. */
export interface TreeState {
  /** Null before the first commit. */
  head: string | null;
  /** Null: detached HEAD. */
  branch: string | null;
  /**
   * By path from the top, what differs from HEAD or is new: what git says of it and a fingerprint of what is there. Also
   * what is inside each submodule and nested repository, under its folder.
   */
  files: Record<string, string>;
  /** The folders of the submodules and nested repositories among them, each ending in `/`; not there when there is none. */
  nested?: string[];
}

export interface TreeChanges {
  files: string[];
  /** Those of `files` that are a file git does not track, or were one and are gone without being committed. */
  untrackedFiles: string[];
  branch: { from: string | null; to: string | null } | null;
  head: { from: string | null; to: string | null } | null;
}

export interface TreeGit extends ProtectedGit {
  /** As `git`, with `stdin` written to the command. */
  input(stdin: string, ...args: string[]): Promise<CommandResult>;
}

export interface TreeReader {
  ops: IFileOps;
  /** The top of the working tree. */
  root: string;
  gitFor(dirPath: string): TreeGit;
  /** Throws when the read ran out of its time or was called off. */
  checkTime(): void;
}

/** What the reads of one working tree and the repositories inside it come to. */
interface Walk {
  /** A map: a name such as `__proto__` is a file like any other. */
  files: Map<string, string>;
  entries: number;
  repositories: number;
  nested: string[];
}

interface Listed {
  name: GitName;
  /** What git says of the path. */
  said: string;
}

async function output(command: Promise<CommandResult>, what: string): Promise<string> {
  const { exitCode, stdout, stderr } = await command;
  if (exitCode !== 0) throw new Error(`${what} failed: ${stderr.trim() || `exit ${exitCode}`}`);
  return stdout;
}

/** Exit 1 of a `--quiet` question is the answer "there is none". */
async function optional(command: Promise<CommandResult>, what: string): Promise<string | null> {
  const result = await command;
  return result.exitCode === 1 ? null : (await output(Promise.resolve(result), what)).trim();
}

const lines = (stdout: string): string[] => stdout.split('\n').filter((line) => line !== '');

/** How many space-separated fields stand before the path in an entry of `status --porcelain=v2`. */
const FIELDS_BEFORE_PATH: Record<string, number> = { '1': 8, u: 10, '?': 1 };

function parseStatusLine(line: string): Listed {
  const fields = line.split(' ');
  const before = FIELDS_BEFORE_PATH[fields[0]];
  if (before === undefined || fields.length <= before) throw new Error('git status answered in an unexpected form');
  return { name: unquoteGitPath(fields.slice(before).join(' ')), said: fields.slice(0, before).join(' ') };
}

/** `ls-files -v`: a lower-case tag is `assume-unchanged`, `S` (or `s`) is `skip-worktree`. */
const isFlagged = (line: string): boolean => line[0] === 'S' || line[0] !== line[0].toUpperCase();

/** Git says of a tracked file that is gone that its mode in the working tree is 0. */
const isGone = (said: string): boolean => said.startsWith('1 ') && said.split(' ')[5] === '000000';

const pathIn = (ops: IFileOps, dirPath: string, name: string): string => (
  pathApiFor(ops.platform).join(dirPath, ...name.split('/').filter((part) => part !== ''))
);

function withoutContent(stat: FileStat): string {
  if (stat.ctimeMs === undefined) throw new Error('The host does not say when a large file was changed');
  return `large ${stat.size} ${stat.mtimeMs} ${stat.ctimeMs}`;
}

/**
 * Fingerprints of what is at each path. No filter runs and nothing is written to the repository; a link is not followed. A
 * name that is not UTF-8 cannot be looked at here: git reads it by its quoted form.
 */
async function fingerprints(reader: TreeReader, git: TreeGit, dirPath: string, listed: readonly Listed[]): Promise<Map<string, string>> {
  const { ops } = reader;
  const found = new Map<string, string>();
  const hashed: Array<{ name: GitName; mode: string }> = [];
  for (const { name, said } of listed) {
    reader.checkTime();
    if (name.bytesOnly) {
      if (isGone(said)) found.set(name.text, 'absent');
      else hashed.push({ name, mode: '' });
      continue;
    }
    const target = pathIn(ops, dirPath, name.text);
    const stat = await ops.stat(target, { followLinks: false });
    // The mode of a new file is in nothing git says of it.
    const mode = said.startsWith('?') && stat?.kind === 'file' && (stat.mode & 0o111) !== 0 ? ' executable' : '';
    if (stat === null) found.set(name.text, 'absent');
    else if (stat.kind === 'symlink') found.set(name.text, `link ${await ops.readlink(target)}`);
    else if (stat.kind !== 'file') found.set(name.text, stat.kind);
    else if (stat.size > MAX_HASHED_BYTES) found.set(name.text, `${withoutContent(stat)}${mode}`);
    else hashed.push({ name, mode });
  }
  if (hashed.length === 0) return found;
  const hashes = lines(await output(
    git.input(hashed.map(({ name }) => `${name.written}\n`).join(''), 'hash-object', '--no-filters', '--stdin-paths'), 'git hash-object',
  ));
  if (hashes.length !== hashed.length) throw new Error('git hash-object answered in an unexpected form');
  hashed.forEach(({ name, mode }, i) => found.set(name.text, `${hashes[i].trim()}${mode}`));
  return found;
}

/** Whether every folder above the path is there; each one is asked for once. */
async function hasFolders(reader: TreeReader, dirPath: string, name: string, seen: Map<string, boolean>): Promise<boolean> {
  const parts = name.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const folder = parts.slice(0, i).join('/');
    let there = seen.get(folder);
    if (there === undefined) {
      reader.checkTime();
      there = (await reader.ops.stat(pathIn(reader.ops, dirPath, folder)))?.kind === 'directory';
      seen.set(folder, there);
    }
    if (!there) return false;
  }
  return true;
}

/** The files git was told not to look at, those that are there, and what stands for the list of all of them. */
async function flaggedFiles(reader: TreeReader, git: TreeGit, dirPath: string): Promise<{ present: Listed[]; digest: string | null }> {
  const flagged = lines(await output(git.git(...QUOTED, 'ls-files', '-v'), 'git ls-files')).filter(isFlagged);
  const present: Listed[] = [];
  const folders = new Map<string, boolean>();
  for (const line of flagged) {
    reader.checkTime();
    const name = unquoteGitPath(line.slice(2));
    // A sparse checkout flags what it left out, mostly whole folders: only what is there is read.
    if (!name.bytesOnly && await hasFolders(reader, dirPath, name.text, folders)
      && await reader.ops.stat(pathIn(reader.ops, dirPath, name.text), { followLinks: false }) !== null) {
      present.push({ name, said: line[0] });
    }
  }
  return { present, digest: flagged.length === 0 ? null : createHash('sha256').update(flagged.join('\n')).digest('hex') };
}

/** Whether the folder is the top of a repository of its own; a submodule that was not checked out is none. */
async function isRepository(reader: TreeReader, dirPath: string): Promise<boolean> {
  const { ops, root } = reader;
  if (await ops.stat(pathApiFor(ops.platform).join(dirPath, '.git'), { followLinks: false }) === null) return false;
  const real = await ops.realpath(dirPath);
  if (!isHostPathContained(ops.platform, { target: real, allowedRoot: await ops.realpath(root) })) {
    throw new Error('A repository inside the working tree leads out of it');
  }
  const top = await output(reader.gitFor(dirPath).git('rev-parse', '--show-toplevel'), 'git rev-parse');
  if (await ops.realpath(normalizeGitPath(ops.platform, top.trim())) !== real) throw new Error('A repository inside the working tree cannot be read');
  return true;
}

/** A clean submodule at the recorded commit, as `git submodule update --init` leaves it. */
const CHECKED_OUT = 'checked out';

/** Reads the repository at `dirPath` and those inside it into `walk`, each path behind `prefix`. */
async function readRepository(reader: TreeReader, walk: Walk, dirPath: string, prefix: string): Promise<{ head: string | null; branch: string | null }> {
  const git = reader.gitFor(dirPath);
  await git.loadFilterOverrides();
  const head = await optional(git.git('rev-parse', '--verify', '--quiet', 'HEAD'), 'git rev-parse');
  const branch = await optional(git.git('symbolic-ref', '--quiet', '--short', 'HEAD'), 'git symbolic-ref');
  // `status.showStash` would add a header line to the entries.
  const status = await output(
    git.git(...QUOTED, 'status', '--porcelain=v2', '-uall', '--no-renames', '--no-show-stash', '--ignore-submodules=dirty'), 'git status',
  );
  const flagged = await flaggedFiles(reader, git, dirPath);
  const listed = new Map<string, Listed>();
  for (const entry of lines(status).map(parseStatusLine)) {
    // A path taken out of the index and still there is both a tracked change and a new file: neither is to be lost.
    const known = listed.get(entry.name.text);
    listed.set(entry.name.text, known ? { name: entry.name, said: `${known.said} ${entry.said}` } : entry);
  }
  for (const { name, said } of flagged.present) {
    const known = listed.get(name.text);
    listed.set(name.text, { name, said: known ? `${known.said} ${said}` : said });
  }
  walk.entries += listed.size;
  if (walk.entries > MAX_TREE_ENTRIES) {
    throw new Error(`${walk.entries} files are changed or new; ${MAX_TREE_ENTRIES} at most are compared`);
  }
  const content = await fingerprints(reader, git, dirPath, [...listed.values()]);
  for (const { name, said } of listed.values()) walk.files.set(`${prefix}${name.text.replace(/\/$/, '')}`, `${said} ${content.get(name.text)}`);
  if (flagged.digest !== null) walk.files.set(`${prefix}${FLAGS_ENTRY}`, flagged.digest);

  const modules = await submodulePaths(git.git, pathApiFor(reader.ops.platform).join(dirPath, '.gitmodules'));
  const folders = [...content].filter(([, what]) => what === 'directory').map(([name]) => name.replace(/\/$/, ''));
  for (const folder of new Set([...folders, ...modules])) {
    reader.checkTime();
    const child = pathIn(reader.ops, dirPath, folder);
    if ((await reader.ops.stat(child, { followLinks: false }))?.kind !== 'directory' || !await isRepository(reader, child)) continue;
    walk.nested.push(`${prefix}${folder}/`);
    if (++walk.repositories > MAX_REPOSITORIES) throw new Error(`More than ${MAX_REPOSITORIES} repositories are inside the working tree`);
    const inside = `${prefix}${folder}/`;
    const inner = await readRepository(reader, walk, child, inside);
    const said = walk.files.get(`${prefix}${folder}`);
    const asRecorded = said === undefined && inner.branch === null && ![...walk.files.keys()].some((path) => path.startsWith(inside));
    walk.files.set(`${prefix}${folder}`, asRecorded ? CHECKED_OUT : `${said ?? ''} repo ${inner.head} ${inner.branch}`);
  }
  return { head, branch };
}

export async function readTreeState(reader: TreeReader): Promise<TreeState> {
  const walk: Walk = { files: new Map(), entries: 0, repositories: 0, nested: [] };
  const { head, branch } = await readRepository(reader, walk, reader.root, '');
  return { head, branch, files: Object.fromEntries(walk.files), ...(walk.nested.length > 0 && { nested: walk.nested }) };
}

/** The names of what a move of HEAD changed, so that what was edited and committed is named too. */
async function committedBetween(reader: TreeReader, from: string | null, to: string | null): Promise<string[]> {
  if (from === to || to === null) return [];
  const { git } = reader.gitFor(reader.root);
  const listed = from === null
    ? git(...QUOTED, 'ls-tree', '-r', '--name-only', to)
    : git(...QUOTED, 'diff', '--name-only', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', from, to, '--');
  return lines(await output(listed, 'git diff')).map((line) => unquoteGitPath(line).text);
}

/** An entry of a new file that is there as a file: not a link, a folder or a repository. */
const UNTRACKED_FILE = /^\? ([0-9a-f]{40,64}|large [\d. ]+)( executable)?$/;

/** What differs from `before`; null when nothing does. */
export async function treeChangesSince(reader: TreeReader, before: TreeState): Promise<TreeChanges | null> {
  const after = await readTreeState(reader);
  const [was, is] = [before, after].map((state) => new Map(Object.entries(state.files)));
  // Checking a submodule out changes nothing; the other way round (its `.git` is gone) what is in it is not seen any more.
  const wasCheckedOut = (path: string): boolean => !was.has(path) && is.get(path) === CHECKED_OUT;
  const files = new Set([...was.keys(), ...is.keys()].filter((path) => was.get(path) !== is.get(path) && !wasCheckedOut(path)));
  const committed = await committedBetween(reader, before.head, after.head);
  for (const path of committed) files.add(path);
  const branch = before.branch === after.branch ? null : { from: before.branch, to: after.branch };
  const head = before.head === after.head ? null : { from: before.head, to: after.head };
  if (files.size === 0 && branch === null && head === null) return null;
  const sorted = [...files].sort();
  // A file of a repository inside is none of these: what became of it there is not followed.
  const nested = [...before.nested ?? [], ...after.nested ?? []];
  const untrackedFiles = sorted.filter((path) => (
    !committed.includes(path) && !nested.some((folder) => path.startsWith(folder))
    && UNTRACKED_FILE.test(is.get(path) ?? was.get(path) ?? '')
  ));
  return { files: sorted, untrackedFiles, branch, head };
}
