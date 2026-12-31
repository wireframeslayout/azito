import { createHash } from 'crypto';
import { hostPathFor } from '@azito/shared';
import type { CommandResult } from '../../shared/exec/commandSpec';
import type { IServerTransport } from '../servers/transport/ServerTransport';
import { combinedOutput, runGit } from './runGit';

const READ_TIMEOUT_MS = 60_000;
const OUTPUT_BYTES = 64 * 1024 * 1024;
const QUIET_POLL_MS = 500;

/** What is left of an operation git was in the middle of, by its path under the Git folder. */
const OPERATIONS: ReadonlyArray<readonly [string, string]> = [
  ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'], ['sequencer', 'sequence'], ['BISECT_LOG', 'bisect'], ['index.lock', 'index_locked'],
];

const nul = (stdout: string): string[] => stdout.split('\0').filter((entry) => entry !== '');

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
    const listed = await this.read('rev-parse', ...OPERATIONS.flatMap(([file]) => ['--git-path', file]));
    const paths = listed.split(/\r?\n/).filter((line) => line !== '');
    if (paths.length !== OPERATIONS.length) throw new Error('git rev-parse answered in an unexpected form');
    const files = this.transport.files();
    const api = hostPathFor(files.platform);
    for (const [at, [, name]] of OPERATIONS.entries()) {
      const path = api.isAbsolute(paths[at]) ? paths[at] : api.join(this.dir, paths[at]);
      if (await files.stat(path) !== null) return name;
    }
    return null;
  }

  /** The files that are not committed, new ones included; ignored ones are not. */
  async uncommitted(): Promise<string[]> {
    return (await this.status('all')).map(({ path }) => path);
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
   * The files of this folder that taking `from` in could lose without git saying so: ones git does not track (an ignored
   * one is overwritten in silence), and ones it was told not to look at (git drops an edit of an `assume-unchanged` file it
   * was about to write or remove, also when it then refuses). Asked of the file system itself, so that a name that differs
   * only in case is found where the file system takes it for the same.
   */
  async atRisk(into: string, from: string): Promise<string[]> {
    const { written, removed } = await this.touched(into, from);
    if (written.length === 0 && removed.length === 0) return [];
    const ignoreCase = (await this.answer('config', '--type=bool', '--get', 'core.ignorecase'))?.trim() === 'true';
    const fold = (path: string): string => (ignoreCase ? path.toLowerCase() : path);
    const tracked = new Set<string>();
    const hidden = new Set<string>();
    for (const entry of nul(await this.read('ls-files', '-v', '-z'))) {
      const path = fold(entry.slice(2));
      tracked.add(path);
      // A lower-case tag is `assume-unchanged`, `S` is `skip-worktree`.
      if (entry[0] === 'S' || entry[0] !== entry[0].toUpperCase()) hidden.add(path);
    }
    const files = this.transport.files();
    const api = hostPathFor(files.platform);
    const kinds = new Map<string, string | null>();
    const kindOf = async (path: string): Promise<string | null> => {
      if (!kinds.has(path)) kinds.set(path, (await files.stat(api.join(this.dir, ...path.split('/')), { followLinks: false }))?.kind ?? null);
      return kinds.get(path)!;
    };
    const untrackedUnder = async (path: string): Promise<boolean> => (
      nul(await this.read('ls-files', '--others', '-z', '--', `:(literal)${path}`)).length > 0
    );
    const risk = new Set<string>();
    // Removing leaves what git does not track alone; only a file it was told not to look at is lost.
    for (const path of removed) {
      if (hidden.has(fold(path)) && await kindOf(path) !== null) risk.add(path);
    }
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
          if (!tracked.has(fold(prefix)) || hidden.has(fold(prefix))) risk.add(prefix);
          break;
        }
        // A folder where a file is to be: git removes it, with what it does not track. A submodule is left as it is.
        if (depth === parts.length && !tracked.has(fold(prefix)) && await untrackedUnder(prefix)) risk.add(prefix);
      }
    }
    return [...risk];
  }

  /** The paths of this folder a merge of `from` can write to, and the ones it can remove. */
  private async touched(into: string, from: string): Promise<{ written: string[]; removed: string[] }> {
    const listed = nul(await this.read('diff', '--name-status', '--no-renames', '-z', `${into}...${from}`, '--'));
    const written: string[] = [];
    const removed: string[] = [];
    for (let at = 0; at < listed.length; at += 2) (listed[at] === 'D' ? removed : written).push(listed[at + 1]);
    // What the other side changed under a name this side has since given another is written under that name.
    const changed = new Set([...written, ...removed]);
    const renamed = nul(await this.read('diff', '--name-status', '-M', '--diff-filter=R', '-z', `${from}...${into}`, '--'));
    for (let at = 0; at < renamed.length; at += 3) {
      if (changed.has(renamed[at + 1])) written.push(renamed[at + 2]);
    }
    return { written, removed };
  }

  /**
   * `git merge --no-ff` of the commit. Resolves with what git said, a refusal or a conflict included; rejects when it did
   * not end in time (it has been told to stop then, which `waitUntilQuiet` sees through).
   */
  async merge(from: string, branch: string, identity: ReadonlyArray<{ key: string; value: string }>, timeoutMs: number): Promise<CommandResult> {
    const settings = [
      this.marker, 'commit.gpgSign=false', 'rerere.enabled=false', 'merge.autoStash=false', 'submodule.recurse=false',
      'core.editor=true', 'pull.twohead=ort', `branch.${branch}.mergeoptions=`, ...identity.map(({ key, value }) => `${key}=${value}`),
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

  /**
   * Waits until no merge of this folder runs any more. False when one still does at the end of the time, or when the
   * processes of the host cannot be listed: nothing may be told from the folder then.
   */
  async waitUntilQuiet(timeoutMs: number): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const processes = await this.transport.listProcesses().catch(() => null);
      if (processes === null) return false;
      if (!processes.some(({ commandLine }) => commandLine.includes(this.marker))) return true;
      if (Date.now() >= until) return false;
      await new Promise((resolve) => setTimeout(resolve, QUIET_POLL_MS));
    }
  }

  private base(): string[] {
    return [...this.hooksArgs, '-c', 'core.fsmonitor=false'];
  }

  private run(args: string[]): Promise<CommandResult> {
    return runGit(this.transport, this.dir, [...this.base(), ...args], { timeoutMs: READ_TIMEOUT_MS, maxOutputBytes: OUTPUT_BYTES });
  }

  private async read(...args: string[]): Promise<string> {
    const result = await this.run(args);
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
