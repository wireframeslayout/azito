import { createHash, randomBytes } from 'crypto';
import { hostPathFor } from '@azito/shared';
import type { CommandResult, CommandSpecOptions } from '../../shared/exec/commandSpec';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import type { StatusEntry } from './porcelainStatus';
import { combinedOutput, runGit } from './runGit';

const READ_TIMEOUT_MS = 60_000;
const OUTPUT_BYTES = 64 * 1024 * 1024;
const QUIET_POLL_MS = 500;
/** The start of the name of every index made to look behind the marks; one older than this was left by a hub that went away. */
const HIDDEN_INDEX = 'azito-hidden-index';
/** The names AZITO gives its hidden index and its lock: the fixed one of before, and the one with a random end. */
const HIDDEN_INDEX_NAME = new RegExp(`^${HIDDEN_INDEX}(-[0-9a-f]{16})?(\\.lock)?$`);
const HIDDEN_INDEX_STALE_MS = 10 * READ_TIMEOUT_MS;

/** What is left of an operation git was in the middle of, by its path under the Git folder. */
const OPERATIONS: ReadonlyArray<readonly [string, string]> = [
  ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'], ['sequencer', 'sequence'], ['BISECT_LOG', 'bisect'], ['index.lock', 'index_locked'],
];

const nul = (stdout: string): string[] => stdout.split('\0').filter((entry) => entry !== '');

/** Whether no merge of the folder runs, one does, or it cannot be told. */
export type MergeProcesses = 'quiet' | 'running' | 'unlisted';

/** The names of the paths, by the folder each is in. */
function byFolder(paths: Iterable<string>): Map<string, string[]> {
  const folders = new Map<string, string[]>();
  for (const path of paths) {
    const at = path.lastIndexOf('/');
    const folder = at < 0 ? '' : path.slice(0, at);
    folders.set(folder, [...folders.get(folder) ?? [], path.slice(at + 1)]);
  }
  return folders;
}

/** Whether the name is one git gives a changed path out of the way: the path's name, a mark, and maybe a number. */
function isAliasOf(name: string, changed: ReadonlySet<string>, marks: readonly string[]): boolean {
  for (let at = name.indexOf('~'); at >= 0; at = name.indexOf('~', at + 1)) {
    if (marks.some((mark) => name.startsWith(mark, at)) && changed.has(name.slice(0, at))) return true;
  }
  return false;
}

/**
 * Git in one worktree, for taking another branch into it without anyone looking. No hook, editor, signature, autostash or
 * recorded resolution of the person's takes part, and no configuration file is written.
 */
export class GitMerge {
  /** Put on the command line of the merge, so that one that outlived the hub is found again. */
  private readonly marker: string;

  /** `hooksArgs`: `-c core.hooksPath=<empty folder>`, so that no hook of the repository runs. */
  constructor(private readonly transport: IServerTransport, private readonly dir: string, private readonly hooksArgs: readonly string[]) {
    this.marker = `azito.merge=${createHash('sha256').update(dir).digest('hex').slice(0, 24)}`;
  }

  async head(): Promise<string> {
    return (await this.read('rev-parse', '--verify', 'HEAD^{commit}')).trim();
  }

  /** The commit the branch is at; never a tag of the same name. */
  async tip(branch: string): Promise<string> {
    return (await this.read('rev-parse', '--verify', `refs/heads/${branch}^{commit}`)).trim();
  }

  /** The branch that is checked out, or null when HEAD is detached. */
  async branch(): Promise<string | null> {
    const found = await this.answer('symbolic-ref', '--quiet', 'HEAD');
    // The full name: the short one of a branch that shares its name with a tag is `heads/<name>`.
    return found === null ? null : found.trim().replace(/^refs\/heads\//, '');
  }

  /** What git is in the middle of here, or null. */
  async operation(): Promise<string | null> {
    const paths = await this.gitPaths(OPERATIONS.map(([file]) => file));
    for (const [at, [, name]] of OPERATIONS.entries()) {
      if (await this.transport.files().stat(paths[at]) !== null) return name;
    }
    return null;
  }

  /** Where the lock of the index lies, when there is one. */
  async indexLock(): Promise<string | null> {
    const [path] = await this.gitPaths(['index.lock']);
    return await this.transport.files().stat(path) === null ? null : path;
  }

  /** The files that are not committed, new ones included; ignored ones are not. */
  async uncommitted(): Promise<StatusEntry[]> {
    return (await this.status('all')).map(({ path, staged }) => ({ path, untracked: staged === '?' }));
  }

  /**
   * The tracked files with a change. What a submodule has checked out, and what is in it, is not one: a merge leaves it
   * as it is. A submodule pointed somewhere else in the index is one.
   */
  async trackedChanges(): Promise<string[]> {
    return (await this.status('no'))
      .filter(({ staged, submodule }) => !(submodule && staged === '.'))
      .map(({ path }) => path);
  }

  async isAncestor(commit: string, of: string): Promise<boolean> {
    return await this.answer('merge-base', '--is-ancestor', commit, of) !== null;
  }

  /** The commit on the way from `into` to HEAD that merges exactly `from` into `into`, or null. */
  async mergeCommit(into: string, from: string): Promise<string | null> {
    const listed = await this.read('rev-list', '--merges', '--parents', `${into}..HEAD`);
    const found = listed.split('\n').map((line) => line.trim().split(' ')).find((ids) => ids.length === 3 && ids[1] === into && ids[2] === from);
    return found ? found[0] : null;
  }

  async unmerged(): Promise<string[]> {
    return [...new Set(nul(await this.read('ls-files', '-u', '-z')).map((entry) => entry.slice(entry.indexOf('\t') + 1)))];
  }

  async mergeHead(): Promise<string | null> {
    return (await this.answer('rev-parse', '--verify', '--quiet', 'MERGE_HEAD'))?.trim() ?? null;
  }

  /**
   * The files of this folder that taking `from` in could lose without git saying so: ones it was told not to look at and
   * that are edited, wherever they are (git drops such an edit when it writes or removes the file, and also when it only
   * refuses a merge), and the ones of {@link untrackedAtRisk}.
   */
  async atRisk(into: string, from: string): Promise<string[]> {
    return [...new Set([...await this.hiddenEdits(), ...await this.untrackedAtRisk(into, from)])];
  }

  /**
   * What git does not track here (ignored files included: they are overwritten in silence) at a place taking `from` in
   * writes to or removes from. With directory renames off, those are the paths `from` changed, under the names they have
   * there or here, and the `name~HEAD` / `name~<commit>` git makes where a file and a folder, or two types, meet. Asked of
   * the file system itself, so that a name that differs only in case is found where it takes it for the same. After a
   * merge that did not happen, what is found here is what it left.
   */
  async untrackedAtRisk(into: string, from: string): Promise<string[]> {
    const { written, removed, either } = await this.changes(into, from);
    if (either.size === 0) return [];
    const ignoreCase = (await this.answer('config', '--type=bool', '--get', 'core.ignorecase'))?.trim() === 'true';
    const fold = (path: string): string => (ignoreCase ? path.toLowerCase() : path);
    const tracked = new Set(nul(await this.read('ls-files', '-z')).map(fold));
    const files = this.transport.files();
    const api = hostPathFor(files.platform);
    const absolute = (path: string): string => (path === '' ? this.dir : api.join(this.dir, ...path.split('/')));
    const kinds = new Map<string, string | null>();
    // Nothing is below what is not a folder, and it is not asked for: the file system would refuse the question.
    const kindOf = async (path: string): Promise<string | null> => {
      if (!kinds.has(path)) {
        const at = path.lastIndexOf('/');
        const below = at < 0 || await kindOf(path.slice(0, at)) === 'directory';
        kinds.set(path, below ? (await files.stat(absolute(path), { followLinks: false }))?.kind ?? null : null);
      }
      return kinds.get(path)!;
    };
    const untrackedUnder = async (path: string): Promise<boolean> => (
      nul(await this.read('ls-files', '--others', '-z', '--', `:(literal)${path}`)).length > 0
    );
    const risk = new Set<string>();
    for (const path of written) {
      // A name that did not come through as UTF-8 cannot be looked for.
      if (path.includes('\uFFFD')) {
        risk.add(path);
        continue;
      }
      const parts = path.split('/');
      for (let depth = 1; depth <= parts.length; depth++) {
        const prefix = parts.slice(0, depth).join('/');
        const kind = await kindOf(prefix);
        if (kind === null) break;
        if (kind !== 'directory') {
          if (!tracked.has(fold(prefix))) risk.add(prefix);
          break;
        }
        // A folder where a file is to be: git removes it, with what it does not track. A submodule is left as it is.
        if (depth === parts.length && !tracked.has(fold(prefix)) && await untrackedUnder(prefix)) risk.add(prefix);
      }
    }
    // A name the other side no longer tracks: a merge that is taken back removes what lies there now.
    const untouched = await this.goneOnBothSides(into, from);
    for (const path of removed) {
      if (tracked.has(fold(path)) || untouched.has(path)) continue;
      const kind = await kindOf(path);
      if (kind !== null && (kind !== 'directory' || await untrackedUnder(path))) risk.add(path);
    }
    for (const [folder, names] of byFolder(either)) {
      if (folder !== '' && await kindOf(folder) !== 'directory') continue;
      const changed = new Set(names.map(fold));
      for (const { name } of await files.list(absolute(folder))) {
        const path = folder === '' ? name : `${folder}/${name}`;
        if (!tracked.has(fold(path)) && isAliasOf(fold(name), changed, [fold('~HEAD'), fold(`~${from}`)])) risk.add(path);
      }
    }
    return [...risk];
  }

  /**
   * The files marked `assume-unchanged` or `skip-worktree` whose content is not the index's. git compares them itself, in an
   * index of its own that holds only them without the marks; one that is not there (a sparse checkout) costs it one look.
   */
  private async hiddenEdits(): Promise<string[]> {
    // A lower-case tag is `assume-unchanged`, `S` is `skip-worktree`.
    const hidden = new Set(nul(await this.read('ls-files', '-v', '-z'))
      .filter((entry) => entry[0] === 'S' || entry[0] !== entry[0].toUpperCase())
      .map((entry) => entry.slice(2)));
    if (hidden.size === 0) return [];
    const entries = nul(await this.read('ls-files', '-s', '-z')).filter((entry) => hidden.has(entry.slice(entry.indexOf('\t') + 1)));
    const files = this.transport.files();
    const api = hostPathFor(files.platform);
    // A name of its own each time: a lock that a git of an earlier one left stands in no later one's way.
    const [index] = await this.gitPaths([`${HIDDEN_INDEX}-${randomBytes(8).toString('hex')}`]);
    const discard = async (): Promise<void> => {
      for (const path of [index, `${index}.lock`]) {
        if (await files.stat(path) !== null) await files.remove(path);
      }
    };
    const inIt = { env: { GIT_INDEX_FILE: index } };
    await this.discardStaleIndexes(api.dirname(index));
    try {
      await this.readWith({ ...inIt, stdin: entries.map((entry) => `${entry}\0`).join('') }, 'update-index', '-z', '--index-info');
      await this.readWith(inIt, 'update-index', '-q', '--refresh');
      return nul(await this.readWith(inIt, 'diff-files', '--name-only', '-z', '--diff-filter=d', '--ignore-submodules=all'));
    } finally {
      await discard();
    }
  }

  private async discardStaleIndexes(folder: string): Promise<void> {
    const files = this.transport.files();
    const api = hostPathFor(files.platform);
    for (const { name } of await files.list(folder)) {
      if (!HIDDEN_INDEX_NAME.test(name)) continue;
      const path = api.join(folder, name);
      // By the clock of the machine that holds it.
      const found = await files.stat(path, { followLinks: false, withAge: true });
      if (found?.kind === 'file' && found.ageMs! > HIDDEN_INDEX_STALE_MS) await files.remove(path);
    }
  }

  /**
   * The paths both sides removed without moving them anywhere, when they parted in one place: taking `from` in neither
   * writes nor removes them, so what lies there now is left alone. A file a side renamed is not one: git may hold its old
   * name in the index of a conflict, and take the file with it when the merge is taken back.
   */
  private async goneOnBothSides(into: string, from: string): Promise<Set<string>> {
    const bases = await this.mergeBases(into, from);
    if (bases.length !== 1) return new Set();
    const gone = async (tip: string): Promise<string[]> => {
      const listed = nul(await this.read('diff', '--name-status', '--find-renames', '-l0', '--ignore-submodules=none', '-z', bases[0], tip, '--'));
      const removed: string[] = [];
      for (let at = 0; at < listed.length;) {
        // A rename or a copy names two paths.
        const renamed = listed[at][0] === 'R' || listed[at][0] === 'C';
        if (listed[at] === 'D') removed.push(listed[at + 1]);
        at += renamed ? 3 : 2;
      }
      return removed;
    };
    const here = new Set(await gone(into));
    return new Set((await gone(from)).filter((path) => here.has(path)));
  }

  private async mergeBases(into: string, from: string): Promise<string[]> {
    return (await this.read('merge-base', '--all', into, from)).split('\n').filter((line) => line !== '');
  }

  /** What each side changed since where they parted; more than one such commit can be found, and all of them count. */
  private async changes(into: string, from: string): Promise<{ written: Set<string>; removed: Set<string>; either: Set<string> }> {
    const written = new Set<string>();
    const removed = new Set<string>();
    const either = new Set<string>();
    for (const base of await this.mergeBases(into, from)) {
      for (const tip of [from, into]) {
        const listed = nul(await this.read('diff', '--name-status', '--no-renames', '--ignore-submodules=none', '-z', base, tip, '--'));
        for (let at = 0; at < listed.length; at += 2) {
          const path = listed[at + 1];
          either.add(path);
          if (tip === from) (listed[at] === 'D' ? removed : written).add(path);
        }
      }
    }
    return { written, removed, either };
  }

  /**
   * `git merge --no-ff` of the commit. Resolves with what git said, a refusal or a conflict included; rejects when it did
   * not end in time (it has been told to stop then, which `waitUntilQuiet` sees through).
   */
  async merge(from: string, branch: string, identity: ReadonlyArray<{ key: string; value: string }>, timeoutMs: number): Promise<CommandResult> {
    const settings = [
      this.marker, 'commit.gpgSign=false', 'rerere.enabled=false', 'merge.autoStash=false', 'submodule.recurse=false',
      // A folder git takes to be renamed would have files written under its new name, where nothing was looked for.
      'merge.directoryRenames=false', 'core.editor=true', 'pull.twohead=ort', `branch.${branch}.mergeoptions=`, ...identity.map(({ key, value }) => `${key}=${value}`),
    ];
    return runGit(this.transport, this.dir, [
      ...this.base(), ...settings.flatMap((setting) => ['-c', setting]),
      'merge', '--no-ff', '--no-edit', '--commit', '--no-squash', '--no-gpg-sign', '--no-autostash', '--no-rerere-autoupdate',
      '--no-verify-signatures', from,
    ], { timeoutMs, env: { GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' } });
  }

  async abort(): Promise<void> {
    await this.read('merge', '--abort');
  }

  /** Waits until no merge of this folder runs any more; nothing may be told from the folder unless this is `quiet`. */
  async waitUntilQuiet(timeoutMs: number): Promise<MergeProcesses> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const processes = await this.transport.listProcesses().catch(() => null);
      if (processes === null) return 'unlisted';
      if (!processes.some(({ commandLine }) => commandLine.includes(this.marker))) return 'quiet';
      if (Date.now() >= until) return 'running';
      await new Promise((resolve) => setTimeout(resolve, QUIET_POLL_MS));
    }
  }

  /** The full paths of files under this worktree's Git folder. */
  private async gitPaths(names: readonly string[]): Promise<string[]> {
    const listed = await this.read('rev-parse', ...names.flatMap((name) => ['--git-path', name]));
    const paths = listed.split(/\r?\n/).filter((line) => line !== '');
    if (paths.length !== names.length) throw new Error('git rev-parse answered in an unexpected form');
    const api = hostPathFor(this.transport.files().platform);
    return paths.map((path) => (api.isAbsolute(path) ? path : api.join(this.dir, path)));
  }

  private base(): string[] {
    return [...this.hooksArgs, '-c', 'core.fsmonitor=false'];
  }

  private run(args: string[], options: CommandSpecOptions = {}): Promise<CommandResult> {
    return runGit(this.transport, this.dir, [...this.base(), ...args], { ...options, timeoutMs: READ_TIMEOUT_MS, maxOutputBytes: OUTPUT_BYTES });
  }

  private read(...args: string[]): Promise<string> {
    return this.readWith({}, ...args);
  }

  private async readWith(options: CommandSpecOptions, ...args: string[]): Promise<string> {
    const result = await this.run(args, options);
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${combinedOutput(result)}`);
    return result.stdout;
  }

  /** As `read`, for a question git answers "no" with exit 1. */
  private async answer(...args: string[]): Promise<string | null> {
    const result = await this.run(args);
    if (result.exitCode === 1) return null;
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${combinedOutput(result)}`);
    return result.stdout;
  }

  private async status(untracked: 'all' | 'no'): Promise<Array<{ path: string; staged: string; submodule: boolean }>> {
    const listed = await this.read(
      'status', '--porcelain=v2', '-z', '--no-renames', '--no-show-stash', `--untracked-files=${untracked}`, '--ignore-submodules=none',
    );
    // How many fields stand before the path: `?` one, a changed entry (`1`) eight, an unmerged one (`u`) ten.
    const before: Record<string, number> = { '1': 8, u: 10, '?': 1 };
    return nul(listed).map((entry) => {
      const fields = entry.split(' ');
      const count = before[fields[0]];
      if (count === undefined || fields.length <= count) throw new Error('git status answered in an unexpected form');
      const changed = fields[0] === '1';
      return { path: fields.slice(count).join(' '), staged: changed ? fields[1][0] : '?', submodule: changed && fields[2].startsWith('S') };
    });
  }
}
