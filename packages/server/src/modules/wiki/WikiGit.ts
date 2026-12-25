// The git history of the wiki. Argument arrays only, and nothing of the user's git configuration applies.
import fs from 'node:fs';
import path from 'node:path';
import { buildCommandSpec, type CommandResult, type CommandSpec } from '../../shared/exec/commandSpec';
import { TEMP_PREFIX } from './WikiFiles';

export type RunGitCommand = (spec: CommandSpec) => Promise<CommandResult>;

export const OPERATION_TRAILER = 'Azito-Op';
const AUTHOR = { name: 'azito', email: 'azito@localhost' };
const CONFIG = [
  'init.defaultBranch=main', 'core.autocrlf=false', 'core.eol=lf', 'core.quotepath=false', 'core.longpaths=true',
  'core.hooksPath=.git/no-hooks', 'commit.gpgsign=false', 'gc.autoDetach=false',
];

export class WikiGit {
  constructor(private readonly root: string, private readonly run: RunGitCommand, private readonly platform: NodeJS.Platform) {}

  private env(): Record<string, string> {
    return {
      GIT_DIR: path.join(this.root, '.git'),
      GIT_WORK_TREE: this.root,
      GIT_INDEX_FILE: path.join(this.root, '.git', 'index'),
      GIT_CONFIG_GLOBAL: this.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: AUTHOR.name,
      GIT_AUTHOR_EMAIL: AUTHOR.email,
      GIT_COMMITTER_NAME: AUTHOR.name,
      GIT_COMMITTER_EMAIL: AUTHOR.email,
    };
  }

  private invoke(args: string[]): Promise<CommandResult> {
    const config = CONFIG.flatMap((entry) => ['-c', entry]);
    return this.run(buildCommandSpec('git', [...config, ...args], { cwd: this.root, env: this.env(), timeoutMs: 60_000 }));
  }

  private async must(args: string[]): Promise<string> {
    const result = await this.invoke(args);
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed (${result.exitCode}): ${result.stderr.trim()}`);
    return result.stdout;
  }

  /**
   * Makes the repository usable, also after a process that died in the middle of it. Only the hub works in this folder, so
   * a lock file found at start is left over from a dead git.
   */
  async open(): Promise<void> {
    fs.mkdirSync(this.root, { recursive: true });
    const gitDir = path.join(this.root, '.git');
    for (const lock of ['index.lock', 'HEAD.lock', 'config.lock', 'refs/heads/main.lock']) fs.rmSync(path.join(gitDir, lock), { force: true });
    await this.must(['init', '--quiet', '--template=']);
    fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
    fs.writeFileSync(path.join(gitDir, 'info', 'exclude'), `${TEMP_PREFIX}*\n`);
    const head = await this.invoke(['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (head.exitCode !== 0) await this.must(['commit', '--quiet', '--allow-empty', '-m', 'Start the wiki']);
    await this.must(['reset', '--quiet']);
  }

  /** The content of the file in the last commit, or null when it is not in it. */
  async committed(relativePath: string): Promise<string | null> {
    const object = `HEAD:${relativePath}`;
    const exists = await this.invoke(['cat-file', '-e', object]);
    return exists.exitCode === 0 ? this.must(['cat-file', 'blob', object]) : null;
  }

  async commit(relativePath: string, subject: string, operationKey: string): Promise<string> {
    await this.must(['add', '--all', '--', relativePath]);
    await this.must(['commit', '--quiet', '--allow-empty', '-m', subject, '-m', `${OPERATION_TRAILER}: ${operationKey}`]);
    return (await this.must(['rev-parse', 'HEAD'])).trim();
  }

  async findCommit(operationKey: string): Promise<string | null> {
    const out = await this.must(['log', '-1', '--format=%H', `--grep=^${OPERATION_TRAILER}: ${operationKey}$`]);
    return out.trim() || null;
  }

  async unstage(relativePath: string): Promise<void> {
    await this.must(['reset', '--quiet', '--', relativePath]);
  }
}
