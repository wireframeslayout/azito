// The git history of the wiki, made with plumbing commands only: no hook, filter or attribute runs, nothing of the user's
// git configuration or environment applies, and the shared index is not needed (so nobody's `index.lock` is in the way).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { buildCommandSpec, type CommandResult, type CommandSpec } from '../../shared/exec/commandSpec';
import { runCommandSpec, runHostOf } from '../../shared/exec/runCommandSpec';
import type { HostEnv } from '../../shared/os/hostEnv';
import { replaceFile } from '../../shared/fs/replaceFile';
import { TEMP_PREFIX } from './WikiFiles';
import { LOCK_FILE } from './wikiLock';
import { ownPath } from './wikiPaths';
import { WikiError } from './wikiTypes';

export type RunGitCommand = (spec: CommandSpec) => Promise<CommandResult>;

/** Runs a spec with its `env` as the whole environment. */
export function wikiGitRunner(hostEnv: HostEnv): RunGitCommand {
  return (spec) => runCommandSpec(spec, { ...runHostOf(hostEnv), isolatedEnv: true });
}

export const OPERATION_TRAILER = 'Azito-Op';
const AUTHOR = { name: 'azito', email: 'azito@localhost' };
/** The only variables of the hub's environment git gets. */
const PASSED_ENV = ['PATH', 'PATHEXT', 'SystemRoot', 'windir', 'SystemDrive', 'TEMP', 'TMP', 'TMPDIR'];
const BRANCH = 'refs/heads/main';
const BRANCH_FILE = `.git/${BRANCH}`;
const INDEX_PREFIX = 'azito-index-';
// No reflog: git would append to files nobody looks at.
const REPOSITORY_CONFIG = '[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n\tlogallrefupdates = false\n';
/** What the plumbing commands write (the folders under `objects` are added as they are found). */
const GIT_WRITES = [
  '.git', '.git/HEAD', '.git/index', '.git/packed-refs', '.git/objects', '.git/refs', '.git/refs/heads', BRANCH_FILE,
  '.git/logs', '.git/logs/HEAD', '.git/logs/refs', '.git/logs/refs/heads', '.git/logs/refs/heads/main',
];

export interface WikiGitOptions {
  root: string;
  run: RunGitCommand;
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  log: { warn(message: string): void };
}

export class WikiGit {
  constructor(private readonly options: WikiGitOptions) {}

  private get gitDir(): string {
    return path.join(this.options.root, '.git');
  }

  private env(indexFile: string): Record<string, string> {
    const nowhere = this.options.platform === 'win32' ? 'NUL' : '/dev/null';
    const passed = PASSED_ENV.flatMap((name) => {
      const value = this.options.env[name];
      return value === undefined ? [] : [[name, value] as const];
    });
    return {
      ...Object.fromEntries(passed),
      LC_ALL: 'C',
      GIT_DIR: this.gitDir,
      GIT_WORK_TREE: this.options.root,
      GIT_INDEX_FILE: indexFile,
      GIT_CONFIG_GLOBAL: nowhere,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: AUTHOR.name,
      GIT_AUTHOR_EMAIL: AUTHOR.email,
      GIT_COMMITTER_NAME: AUTHOR.name,
      GIT_COMMITTER_EMAIL: AUTHOR.email,
    };
  }

  private invoke(args: string[], options: { index?: string; stdin?: string } = {}): Promise<CommandResult> {
    const nowhere = this.options.platform === 'win32' ? 'NUL' : '/dev/null';
    const config = [
      `core.hooksPath=${nowhere}`, 'core.fsmonitor=false', `core.excludesFile=${nowhere}`, `core.attributesFile=${nowhere}`,
      'core.autocrlf=false', 'core.quotepath=false', 'core.longpaths=true', 'commit.gpgsign=false', 'gc.auto=0',
    ].flatMap((entry) => ['-c', entry]);
    const env = this.env(options.index ?? path.join(this.gitDir, 'index'));
    const stdin = options.stdin === undefined ? {} : { stdin: options.stdin };
    return this.options.run(buildCommandSpec('git', [...config, ...args], { cwd: this.options.root, env, timeoutMs: 60_000, ...stdin }));
  }

  private async must(args: string[], options: { index?: string; stdin?: string } = {}): Promise<string> {
    const result = await this.invoke(args, options);
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed (${result.exitCode}): ${result.stderr.trim()}`);
    return result.stdout;
  }

  /**
   * Run before every write: whatever git or the hub writes into the repository must be its own file and folder (a link
   * there would be written through), and whatever was put into its configuration or attributes (a filter, a file monitor,
   * an include) is replaced.
   */
  guard(): void {
    for (const part of GIT_WRITES) ownPath(this.options.root, part);
    for (const name of fs.existsSync(path.join(this.gitDir, 'objects')) ? fs.readdirSync(path.join(this.gitDir, 'objects')) : []) {
      ownPath(this.options.root, `.git/objects/${name}`);
    }
    this.writeManaged('.git/config', REPOSITORY_CONFIG);
    this.writeManaged('.git/info/attributes', '* -text -filter -diff -merge -ident -working-tree-encoding\n');
    this.writeManaged('.git/info/exclude', `${TEMP_PREFIX}*\n${LOCK_FILE}*\n`);
  }

  /** The one way the hub writes a file of the repository itself: checked, and replaced in one step. */
  private writeManaged(relativePath: string, content: string): void {
    const file = ownPath(this.options.root, relativePath);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = path.join(path.dirname(file), `${TEMP_PREFIX}${randomBytes(6).toString('hex')}`);
    fs.writeFileSync(temp, content, { flag: 'wx' });
    replaceFile(temp, file);
  }

  /** Makes the repository usable. The caller holds the wiki's lock, so temporary index files found here are dead ones. */
  async open(): Promise<{ isNew: boolean }> {
    ownPath(this.options.root, '.git/HEAD');
    const isNew = !fs.existsSync(path.join(this.gitDir, 'HEAD'));
    if (isNew) await this.must(['init', '--quiet', '--template=']);
    this.guard();
    for (const name of fs.readdirSync(this.gitDir)) {
      if (name.startsWith(INDEX_PREFIX)) fs.rmSync(path.join(this.gitDir, name), { force: true });
    }
    await this.must(['symbolic-ref', 'HEAD', BRANCH]);
    if (await this.head() !== null) {
      await this.syncIndex();
      return { isNew: false };
    }
    const tree = (await this.must(['mktree'], { stdin: '' })).trim();
    const first = (await this.must(['commit-tree', tree, '-F', '-'], { stdin: 'Start the wiki\n' })).trim();
    await this.must(['update-ref', BRANCH, first]);
    return { isNew: true };
  }

  /** A ref lock may be somebody's running git: it is never removed here. */
  assertNotLocked(): void {
    const lock = ['HEAD.lock', `${BRANCH}.lock`].map((name) => path.join(this.gitDir, name)).find((file) => fs.existsSync(file));
    if (lock) throw new WikiError(409, 'wiki_git_locked', `${lock} exists. If no git is running on the wiki, remove it and try again.`);
  }

  async head(): Promise<string | null> {
    const result = await this.invoke(['rev-parse', '--verify', '--quiet', BRANCH]);
    return result.exitCode === 0 ? result.stdout.trim() : null;
  }

  /** The content of the file in the last commit, or null when it is not in it. */
  async committed(relativePath: string): Promise<string | null> {
    const object = `${BRANCH}:${relativePath}`;
    const exists = await this.invoke(['cat-file', '-e', object]);
    return exists.exitCode === 0 ? this.must(['cat-file', 'blob', object]) : null;
  }

  /** Commits this one file as `content` (null removes it) on top of the last commit, whatever the working folder holds. */
  async commit(relativePath: string, content: string | null, subject: string, operationKey: string): Promise<string> {
    this.assertNotLocked();
    const parent = await this.head();
    if (parent === null) throw new Error('The wiki repository has no commit');
    const index = path.join(this.gitDir, `${INDEX_PREFIX}${randomBytes(6).toString('hex')}`);
    try {
      await this.must(['read-tree', parent], { index });
      if (content === null) {
        await this.must(['update-index', '--force-remove', '--', relativePath], { index });
      } else {
        const blob = (await this.must(['hash-object', '-w', '--no-filters', '--stdin'], { stdin: content })).trim();
        await this.must(['update-index', '--add', '--cacheinfo', `100644,${blob},${relativePath}`], { index });
      }
      const tree = (await this.must(['write-tree'], { index })).trim();
      const message = `${subject}\n\n${OPERATION_TRAILER}: ${operationKey}\n`;
      const commit = (await this.must(['commit-tree', tree, '-p', parent, '-F', '-'], { stdin: message })).trim();
      // Only if nobody committed meanwhile.
      await this.must(['update-ref', BRANCH, commit, parent]);
      await this.syncIndex();
      return commit;
    } finally {
      fs.rmSync(index, { force: true });
    }
  }

  /**
   * So that a person's `git status` agrees. Only a cache of the last commit: a failure never fails the change that was
   * committed, it is logged and the next commit or start brings the index up again.
   */
  async syncIndex(): Promise<void> {
    try {
      await this.readLastCommitIntoIndex();
    } catch (err) {
      this.options.log.warn(`[wiki] the git index could not be updated: ${(err as Error).message}`);
    }
  }

  private async readLastCommitIntoIndex(): Promise<void> {
    // A broken index is only a cache of the last commit: it is made again.
    const result = await this.invoke(['read-tree', BRANCH]);
    if (result.exitCode !== 0 && !fs.existsSync(path.join(this.gitDir, 'index.lock'))) {
      fs.rmSync(path.join(this.gitDir, 'index'), { force: true });
      await this.invoke(['read-tree', BRANCH]);
    }
  }

  async findCommit(operationKey: string): Promise<string | null> {
    const out = await this.must(['log', '-1', '--format=%H', `--grep=^${OPERATION_TRAILER}: ${operationKey}$`, BRANCH]);
    return out.trim() || null;
  }
}
