import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// harness/sidekicks/pushing-default/scripts/push.sh の bash 単体テスト。
// temp git repo（bare remote 付き）+ fake gh を PATH 先頭に置いて実行する。
const PUSH_SH = path.resolve(__dirname, '..', '..', '..', '..', '..', 'harness', 'sidekicks', 'pushing-default', 'scripts', 'push.sh');

const FAKE_GH = `#!/usr/bin/env bash
# fake gh: 呼び出しをログに記録し、canned レスポンスを返す
echo "$@" >> "$GH_CALL_LOG"
case "$1 $2" in
  "pr list")
    cat "$GH_PR_LIST_OUTPUT_FILE" 2>/dev/null || echo ""
    ;;
  "pr create")
    echo "https://github.com/example/repo/pull/123"
    ;;
  *)
    exit 1
    ;;
esac
`;

interface TestEnv {
  workDir: string;
  remoteDir: string;
  binDir: string;
  ghCallLog: string;
  ghPrListOutputFile: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' });
}

function setupRepo(): TestEnv {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'push-sh-test-'));
  const remoteDir = path.join(root, 'remote.git');
  const workDir = path.join(root, 'work');
  const binDir = path.join(root, 'bin');
  const ghCallLog = path.join(root, 'gh-calls.log');
  const ghPrListOutputFile = path.join(root, 'gh-pr-list-output.txt');

  execFileSync('git', ['init', '--bare', remoteDir]);
  fs.mkdirSync(workDir);
  git(workDir, ['init', '-b', 'master']);
  git(workDir, ['config', 'user.email', 'test@example.com']);
  git(workDir, ['config', 'user.name', 'Test']);
  git(workDir, ['remote', 'add', 'origin', remoteDir]);
  fs.writeFileSync(path.join(workDir, 'README.md'), 'initial\n');
  git(workDir, ['add', '-A']);
  git(workDir, ['commit', '-m', 'initial']);
  git(workDir, ['push', '-u', 'origin', 'master']);

  fs.mkdirSync(binDir);
  fs.writeFileSync(path.join(binDir, 'gh'), FAKE_GH);
  fs.chmodSync(path.join(binDir, 'gh'), 0o755);
  fs.writeFileSync(ghCallLog, '');

  return { workDir, remoteDir, binDir, ghCallLog, ghPrListOutputFile };
}

function runPushSh(env: TestEnv, extraEnv: Record<string, string>): { stdout: string; status: number } {
  try {
    const stdout = execSync(`bash ${JSON.stringify(PUSH_SH)}`, {
      cwd: env.workDir,
      encoding: 'utf-8',
      env: {
        ...process.env,
        // Run from the conversation of a workflow step, this would be set.
        AZITO_COMMIT_TRACKED_ONLY: '',
        PATH: `${env.binDir}:${process.env.PATH}`,
        GH_CALL_LOG: env.ghCallLog,
        GH_PR_LIST_OUTPUT_FILE: env.ghPrListOutputFile,
        AZITO_COMMIT_MESSAGE: 'feat: test change',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { stdout, status: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; status?: number };
    return { stdout: e.stdout ?? '', status: e.status ?? 1 };
  }
}

describe('push.sh', () => {
  let env: TestEnv;

  beforeEach(() => {
    env = setupRepo();
    // 作業ブランチを切って変更を作る（AZITO の worktree 契約と同じ状態）
    git(env.workDir, ['checkout', '-b', 'task/42-feature']);
    fs.writeFileSync(path.join(env.workDir, 'feature.txt'), 'change\n');
  });

  afterEach(() => {
    fs.rmSync(path.dirname(env.remoteDir), { recursive: true, force: true });
  });

  it('commits, pushes the CURRENT work branch, and creates a PR with --head <work branch>', () => {
    const { stdout, status } = runPushSh(env, { AZITO_PR_TITLE: 'My PR' });
    expect(status).toBe(0);
    expect(stdout).toContain('BRANCH: task/42-feature');
    expect(stdout).toContain('PR_URL: https://github.com/example/repo/pull/123');

    // 作業ブランチが remote に push されている（PushVerifier と同じ検証方法）
    const remoteHeads = git(env.workDir, ['ls-remote', '--heads', 'origin', 'task/42-feature']);
    expect(remoteHeads.trim()).not.toBe('');
    const localSha = git(env.workDir, ['rev-parse', 'HEAD']).trim();
    expect(remoteHeads).toContain(localSha);

    // master は動いていない（checkout -B のような base 破壊がない）
    const masterRemote = git(env.workDir, ['ls-remote', '--heads', 'origin', 'master']).slice(0, 40);
    const masterLocal = git(env.workDir, ['rev-parse', 'master']).trim();
    expect(masterRemote).toBe(masterLocal);

    // gh pr create は --head 作業ブランチ で呼ばれている
    const calls = fs.readFileSync(env.ghCallLog, 'utf-8');
    expect(calls).toContain('pr create --head task/42-feature');
    // AZITO_PR_BASE 未指定なら --base を付けない
    expect(calls).not.toContain('--base');
  });

  it('passes --base when AZITO_PR_BASE is set and the base exists on the remote', () => {
    const { status } = runPushSh(env, { AZITO_PR_BASE: 'master' });
    expect(status).toBe(0);
    const calls = fs.readFileSync(env.ghCallLog, 'utf-8');
    expect(calls).toContain('--base master');
  });

  it('creates a missing PR base branch from AZITO_PR_BASE_FROM without checking out', () => {
    const { status } = runPushSh(env, { AZITO_PR_BASE: 'release/v2', AZITO_PR_BASE_FROM: 'master' });
    expect(status).toBe(0);
    // base ブランチがリモートに作成されている
    const remoteHeads = git(env.workDir, ['ls-remote', '--heads', 'origin', 'release/v2']);
    expect(remoteHeads.trim()).not.toBe('');
    // 現在ブランチは変わっていない（checkout していない）
    expect(git(env.workDir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim()).toBe('task/42-feature');
  });

  it('fails with a clear error when AZITO_PR_BASE is missing on remote and AZITO_PR_BASE_FROM is not set', () => {
    const { status } = runPushSh(env, { AZITO_PR_BASE: 'release/v2' });
    expect(status).toBe(1);
  });

  it('skips PR creation when AZITO_SKIP_PR=1 (still pushes)', () => {
    const { stdout, status } = runPushSh(env, { AZITO_SKIP_PR: '1' });
    expect(status).toBe(0);
    expect(stdout).toContain('Skipping PR creation');
    const remoteHeads = git(env.workDir, ['ls-remote', '--heads', 'origin', 'task/42-feature']);
    expect(remoteHeads.trim()).not.toBe('');
    const calls = fs.readFileSync(env.ghCallLog, 'utf-8');
    expect(calls).not.toContain('pr create');
  });

  it('reuses an existing PR instead of creating a new one', () => {
    fs.writeFileSync(env.ghPrListOutputFile, 'https://github.com/example/repo/pull/99\n');
    const { stdout, status } = runPushSh(env, {});
    expect(status).toBe(0);
    expect(stdout).toContain('PR_URL: https://github.com/example/repo/pull/99 (already exists)');
    const calls = fs.readFileSync(env.ghCallLog, 'utf-8');
    expect(calls).not.toContain('pr create');
  });

  it('fails on detached HEAD without pushing anything', () => {
    git(env.workDir, ['add', '-A']);
    git(env.workDir, ['commit', '-m', 'wip']);
    const sha = git(env.workDir, ['rev-parse', 'HEAD']).trim();
    git(env.workDir, ['checkout', sha]);

    const { status } = runPushSh(env, {});
    expect(status).toBe(1);
    const remoteHeads = git(env.workDir, ['ls-remote', '--heads', 'origin', 'task/42-feature']);
    expect(remoteHeads.trim()).toBe('');
  });

  it('fails when AZITO_COMMIT_MESSAGE is missing', () => {
    const { status } = runPushSh(env, { AZITO_COMMIT_MESSAGE: '' });
    expect(status).not.toBe(0);
  });

  it('succeeds with no changes to commit (push-only rerun)', () => {
    git(env.workDir, ['add', '-A']);
    git(env.workDir, ['commit', '-m', 'already committed']);
    const { stdout, status } = runPushSh(env, { AZITO_SKIP_PR: '1' });
    expect(status).toBe(0);
    expect(stdout).toContain('No changes to commit.');
    expect(stdout).toContain('BRANCH: task/42-feature');
  });
});

describe('push.sh in a step of a workflow (AZITO_COMMIT_TRACKED_ONLY=1)', () => {
  let env: TestEnv;
  const TRACKED_ONLY = { AZITO_COMMIT_TRACKED_ONLY: '1', AZITO_SKIP_PR: '1' };
  const write = (name: string, content = 'x\n'): void => {
    fs.mkdirSync(path.dirname(path.join(env.workDir, name)), { recursive: true });
    fs.writeFileSync(path.join(env.workDir, name), content);
  };
  const committed = (): string[] => git(env.workDir, ['diff', '--name-only', '-z', 'master', 'HEAD']).split('\0').filter((name) => name !== '').sort();

  beforeEach(() => {
    env = setupRepo();
    write('gone.txt');
    git(env.workDir, ['add', '-A']);
    git(env.workDir, ['commit', '-m', 'second']);
    git(env.workDir, ['push', 'origin', 'master']);
    git(env.workDir, ['checkout', '-b', 'task/42-feature']);
  });

  afterEach(() => {
    fs.rmSync(path.dirname(env.remoteDir), { recursive: true, force: true });
  });

  it('commits the tracked changes, removals included, and leaves untracked files where they are, named', () => {
    write('README.md', 'changed\n');
    fs.rmSync(path.join(env.workDir, 'gone.txt'));
    write('pkg/__pycache__/a.pyc');
    const { stdout, status } = runPushSh(env, TRACKED_ONLY);
    expect(status).toBe(0);
    expect(committed()).toEqual(['README.md', 'gone.txt']);
    expect(fs.existsSync(path.join(env.workDir, 'pkg/__pycache__/a.pyc'))).toBe(true);
    expect(stdout).toContain('NOT_ADDED: 1 untracked file(s) were not committed\n  pkg/__pycache__/a.pyc\n');
  });

  it('commits the new files that were named with git add, whatever their names are', () => {
    const named = ['with space.txt', '日本語.txt', '-dash.txt', ...(process.platform === 'win32' ? [] : ['line\nbreak.txt'])];
    for (const name of named) write(name);
    write('left.log');
    git(env.workDir, ['add', '--', ...named]);
    const { stdout, status } = runPushSh(env, TRACKED_ONLY);
    expect(status).toBe(0);
    expect(committed()).toEqual([...named].sort());
    expect(stdout).toContain('NOT_ADDED: 1 untracked file(s)');
  });

  it('succeeds with nothing to commit but untracked files, and shows only the first of many', () => {
    for (let i = 0; i < 25; i += 1) write(`left-${String(i).padStart(2, '0')}.log`);
    const { stdout, status } = runPushSh(env, TRACKED_ONLY);
    expect(status).toBe(0);
    expect(stdout).toContain('No changes to commit.');
    expect(stdout).toContain('NOT_ADDED: 25 untracked file(s)');
    expect(stdout).toContain('left-19.log\n  ... and 5 more');
    expect(stdout).not.toContain('left-20.log');
  });

  it('looks at the whole worktree when run from a folder of it', () => {
    write('README.md', 'changed\n');
    write('sub/new.log');
    execSync(`bash ${JSON.stringify(PUSH_SH)}`, {
      cwd: path.join(env.workDir, 'sub'),
      stdio: 'pipe',
      env: { ...process.env, AZITO_COMMIT_MESSAGE: 'feat: from below', ...TRACKED_ONLY },
    });
    expect(committed()).toEqual(['README.md']);
  });

  it('commits everything as before without the variable', () => {
    write('new.txt');
    expect(runPushSh(env, { AZITO_SKIP_PR: '1' }).status).toBe(0);
    expect(committed()).toEqual(['new.txt']);
  });
});
