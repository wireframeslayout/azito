import type { IFileOps } from '../../shared/fs/fileOps';
import { pathApiFor } from '../../shared/os/hostPath';
import type { CommandResult } from '../../shared/exec/commandSpec';
import { findDirtySubmodules, type ProtectedGit, type SubmoduleSearch } from './dirtySubmodules';

/** More changed and new files than this are not looked through: the state counts as unreadable. */
export const MAX_TREE_ENTRIES = 10_000;
/** The arguments of one `hash-object` stay under what the command line of Windows holds. */
const HASH_ARGS_LENGTH = 8_000;

/** Where a working tree stands. Holds names and fingerprints, never the content of a file. */
export interface TreeState {
  /** Null before the first commit. */
  head: string | null;
  /** Null: detached HEAD. */
  branch: string | null;
  /** By path from the top, what differs from HEAD or is new: what git says of it and a fingerprint of what is there. */
  files: Record<string, string>;
}

export interface TreeChanges {
  files: string[];
  branch: { from: string | null; to: string | null } | null;
  head: { from: string | null; to: string | null } | null;
}

export interface TreeReader extends ProtectedGit {
  ops: IFileOps;
  /** The top of the working tree. */
  root: string;
  gitFor: SubmoduleSearch['gitFor'];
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

/** How many space-separated fields stand before the path in an entry of `status --porcelain=v2`. */
const FIELDS_BEFORE_PATH: Record<string, number> = { '1': 8, u: 10, '?': 1 };

/** The path of each entry, with what git says of it (XY, modes, the object in the index). */
function parseStatusV2(stdout: string): Array<[string, string]> {
  return stdout.split('\0').filter((entry) => entry !== '').map((entry) => {
    const fields = entry.split(' ');
    const before = FIELDS_BEFORE_PATH[fields[0]];
    if (before === undefined || fields.length <= before) throw new Error('git status answered in an unexpected form');
    return [fields.slice(before).join(' '), fields.slice(0, before).join(' ')];
  });
}

function chunksOf(paths: readonly string[]): string[][] {
  const chunks: string[][] = [];
  let length = HASH_ARGS_LENGTH;
  for (const path of paths) {
    if (length + path.length >= HASH_ARGS_LENGTH) {
      chunks.push([]);
      length = 0;
    }
    chunks.at(-1)!.push(path);
    length += path.length + 3;
  }
  return chunks;
}

/** Fingerprints of what is at each path. No filter runs and nothing is written to the repository; a link is not followed. */
async function fingerprints({ git, ops, root }: TreeReader, paths: readonly string[]): Promise<Map<string, string>> {
  const api = pathApiFor(ops.platform);
  const found = new Map<string, string>();
  const regular: string[] = [];
  for (const path of paths) {
    // A name that is not UTF-8 lost bytes on the way here: what is there cannot be looked at.
    if (path.includes('\uFFFD')) throw new Error('A file name is not valid UTF-8');
    const target = api.join(root, ...path.split('/').filter((part) => part !== ''));
    const stat = await ops.stat(target, { followLinks: false });
    if (stat === null) found.set(path, 'absent');
    else if (stat.kind === 'file') regular.push(path);
    else if (stat.kind === 'symlink') found.set(path, `link ${await ops.realpath(target).catch(() => 'broken')}`);
    else found.set(path, stat.kind);
  }
  for (const chunk of chunksOf(regular)) {
    const hashes = (await output(git('hash-object', '--no-filters', '--', ...chunk), 'git hash-object')).split('\n');
    chunk.forEach((path, i) => found.set(path, hashes[i].trim()));
  }
  return found;
}

export async function readTreeState(reader: TreeReader): Promise<TreeState> {
  const { git, loadFilterOverrides, ops, root, gitFor } = reader;
  await loadFilterOverrides();
  const head = await optional(git('rev-parse', '--verify', '--quiet', 'HEAD'), 'git rev-parse');
  const branch = await optional(git('symbolic-ref', '--quiet', '--short', 'HEAD'), 'git symbolic-ref');
  const status = await output(
    // `status.showStash` would add a header line to the entries.
    git('status', '--porcelain=v2', '-z', '-uall', '--no-renames', '--no-show-stash', '--ignore-submodules=dirty'), 'git status',
  );
  const entries = parseStatusV2(status);
  if (entries.length > MAX_TREE_ENTRIES) {
    throw new Error(`${entries.length} files are changed or new; ${MAX_TREE_ENTRIES} at most are compared`);
  }
  const content = await fingerprints(reader, entries.map(([path]) => path));
  const files: Record<string, string> = Object.fromEntries(entries.map(([path, said]) => [path, `${said} ${content.get(path)}`]));
  const submodules = await findDirtySubmodules({ ops, dirPath: root, gitFor });
  if (!submodules.complete) throw new Error('Not every submodule could be looked into');
  for (const [path, commit] of submodules.heads) files[path] = `${files[path] ?? ''} dirty ${commit}`;
  return { head, branch, files };
}

/** The names of what a move of HEAD changed, so that what was edited and committed is named too. */
async function committedBetween({ git }: TreeReader, from: string | null, to: string | null): Promise<string[]> {
  if (from === to || to === null) return [];
  const listed = from === null
    ? git('ls-tree', '-r', '-z', '--name-only', to)
    : git('diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--submodule=short', from, to, '--');
  return (await output(listed, 'git diff')).split('\0').filter((path) => path !== '');
}

/** What differs from `before`; null when nothing does. */
export async function treeChangesSince(reader: TreeReader, before: TreeState): Promise<TreeChanges | null> {
  const after = await readTreeState(reader);
  const listed = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  const files = new Set([...listed].filter((path) => before.files[path] !== after.files[path]));
  for (const path of await committedBetween(reader, before.head, after.head)) files.add(path);
  const branch = before.branch === after.branch ? null : { from: before.branch, to: after.branch };
  const head = before.head === after.head ? null : { from: before.head, to: after.head };
  if (files.size === 0 && branch === null && head === null) return null;
  return { files: [...files].sort(), branch, head };
}
