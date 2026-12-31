// What a merge made with nobody looking can lose, with real git: no file of the person's changes by a byte.
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { LocalTransport } from '../servers/transport/LocalTransport';
import { GitMerge } from './GitMerge';
import { testHubGitSupport } from './testHubGitSupport';

const hostEnv = resolveCurrentHostEnv();
const transport = new LocalTransport(
  { bin: 'tmux', baseArgs: [] } as never, 'http://hub', hostEnv, TaskTempFiles.fromHostEnv(hostEnv),
  { platform: hostEnv.platform as 'linux', arch: 'x64' },
);

let root: string;
let hooks: readonly string[];
let count = 0;

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-merge-')));
  hooks = testHubGitSupport(root).hooksPathArgs();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

type Files = Record<string, string>;

const git = (cwd: string, ...args: string[]): string => execFileSync(
  'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' },
);
const write = (dir: string, files: Files): void => {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
};
const read = (dir: string, name: string): string | null => {
  try {
    return fs.readFileSync(path.join(dir, name), 'utf8');
  } catch {
    return null;
  }
};
const move = (dir: string, from: string, to: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
  git(dir, 'mv', from, to);
};
const commitAll = (dir: string): void => {
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'change');
};

interface Story {
  base: Files;
  /** What each side does to the base; committed afterwards. */
  parent?: (dir: string) => void;
  child?: (dir: string) => void;
}

/** A repository on the parent's side (`main`), with `child` to be taken in. */
function repository({ base, parent, child }: Story): { dir: string; into: string; from: string } {
  const dir = path.join(root, `r${count++}`);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, base);
  commitAll(dir);
  git(dir, 'checkout', '-q', '-b', 'child');
  child?.(dir);
  commitAll(dir);
  git(dir, 'checkout', '-q', 'main');
  parent?.(dir);
  commitAll(dir);
  return { dir, into: git(dir, 'rev-parse', 'HEAD').trim(), from: git(dir, 'rev-parse', 'child').trim() };
}

/** What `BatchMerge` does with a folder: looks, merges when nothing is at risk, and takes a conflict back. */
async function takeIn({ dir, into, from }: { dir: string; into: string; from: string }): Promise<'risk' | 'merged' | 'conflict' | 'refused'> {
  const merge = new GitMerge(transport, dir, hooks);
  if ((await merge.atRisk(into, from)).length > 0) return 'risk';
  const result = await merge.merge(from, 'main', [{ key: 'user.name', value: 't' }, { key: 'user.email', value: 't@example.invalid' }], 60_000);
  if (result.exitCode === 0) return 'merged';
  if (result.exitCode !== 1 || (await merge.unmerged()).length === 0 || await merge.mergeHead() !== from) return 'refused';
  await merge.abort();
  return 'conflict';
}

const hiddenIndexes = (dir: string): string[] => fs.readdirSync(path.join(dir, '.git')).filter((name) => name.startsWith('azito-hidden-index')).sort();

/** Puts the person's files in the folder, takes the other side in, and says what became of the merge and of them. */
async function tried(story: Story, mine: Files, how: 'ignored' | 'untracked') {
  const made = repository(story);
  if (how === 'ignored') fs.appendFileSync(path.join(made.dir, '.git', 'info', 'exclude'), `${Object.keys(mine).map((name) => `/${name}`).join('\n')}\n`);
  write(made.dir, mine);
  const became = await takeIn(made);
  return { became, kept: Object.fromEntries(Object.keys(mine).map((name) => [name, read(made.dir, name)])) };
}

const LINES = '1\n2\n3\n4\n5\n';

describe('a merge made with nobody looking', { timeout: 120_000 }, () => {
  describe.each(['ignored', 'untracked'] as const)('keeps a file of the person\'s that is %s', (how) => {
    it('where the parent renamed a folder the other side adds to: the file stays under the old name', async () => {
      const story: Story = {
        base: { 'old/a': LINES },
        parent: (dir) => move(dir, 'old/a', 'new/a'),
        child: (dir) => write(dir, { 'old/extra.txt': 'child\n' }),
      };
      expect(await tried(story, { 'new/extra.txt': 'mine\n' }, how)).toMatchObject({ kept: { 'new/extra.txt': 'mine\n' } });
    });

    it('where the other side renamed a folder the parent adds to', async () => {
      const story: Story = {
        base: { 'old/a': LINES },
        parent: (dir) => write(dir, { 'old/extra.txt': 'parent\n' }),
        child: (dir) => move(dir, 'old/a', 'new/a'),
      };
      expect(await tried(story, { 'new/extra.txt': 'mine\n' }, how)).toMatchObject({ kept: { 'new/extra.txt': 'mine\n' } });
    });

    it.each<[string, string, string]>([['the parent', 'conf-main.json', 'conf-sub.json'], ['the other side', 'conf-sub.json', 'conf-main.json']])(
      'at the old name of a file both renamed (%s taking %s)', async (_side, parentName, childName) => {
        const story: Story = {
          base: { 'config.json': LINES },
          parent: (dir) => move(dir, 'config.json', parentName),
          child: (dir) => move(dir, 'config.json', childName),
        };
        expect(await tried(story, { 'config.json': 'mine\n' }, how)).toEqual({ became: 'risk', kept: { 'config.json': 'mine\n' } });
      },
    );

    it.each<[string, Story, (from: string) => string]>([
      ['the other side\'s file meets the parent\'s folder', {
        base: { x: 'x' }, parent: (dir) => write(dir, { 'd/f': 'parent\n' }), child: (dir) => write(dir, { d: 'child\n' }),
      }, (from) => `d~${from}`],
      ['the parent\'s file meets the other side\'s folder', {
        base: { x: 'x' }, parent: (dir) => write(dir, { d: 'parent\n' }), child: (dir) => write(dir, { 'd/f': 'child\n' }),
      }, () => 'd~HEAD'],
    ])('under the other name git makes where %s', async (_name, story, alias) => {
      const made = repository(story);
      const name = alias(made.from);
      if (how === 'ignored') fs.appendFileSync(path.join(made.dir, '.git', 'info', 'exclude'), `/${name}\n`);
      write(made.dir, { [name]: 'mine\n' });

      expect(await takeIn(made)).toBe('risk');
      expect(read(made.dir, name)).toBe('mine\n');
    });
  });

  it.each(['--assume-unchanged', '--skip-worktree'])('is not begun beside an edit marked %s, also of a file it would not touch', async (mark) => {
    const made = repository({ base: { 'local.txt': 'base\n', x: 'x' }, child: (dir) => write(dir, { x: 'child' }) });
    git(made.dir, 'update-index', mark, 'local.txt');
    write(made.dir, { 'local.txt': 'mine\n' });

    expect(await new GitMerge(transport, made.dir, hooks).atRisk(made.into, made.from)).toEqual(['local.txt']);
    expect(read(made.dir, 'local.txt')).toBe('mine\n');
  });

  it('is not held up by marks on files nobody edited, or left out of a sparse checkout', async () => {
    const made = repository({ base: { 'same.txt': 'base\n', 'out.txt': 'base\n', x: 'x' }, child: (dir) => write(dir, { x: 'child' }) });
    git(made.dir, 'update-index', '--assume-unchanged', 'same.txt');
    git(made.dir, 'update-index', '--skip-worktree', 'out.txt');
    fs.rmSync(path.join(made.dir, 'out.txt'));
    // Touched and not changed.
    fs.utimesSync(path.join(made.dir, 'same.txt'), new Date(), new Date(Date.now() + 5000));

    expect(await takeIn(made)).toBe('merged');
    expect(git(made.dir, 'ls-files', '-v', 'same.txt', 'out.txt')).toBe('S out.txt\nh same.txt\n');
    expect(hiddenIndexes(made.dir)).toEqual([]);
  });

  it('is not stopped by the lock an earlier look left, and clears only what is old enough', async () => {
    const made = repository({ base: { 'same.txt': 'base\n', x: 'x' }, child: (dir) => write(dir, { x: 'child' }) });
    git(made.dir, 'update-index', '--assume-unchanged', 'same.txt');
    const fresh = 'azito-hidden-index-00000000000000ff.lock';
    const ours = ['azito-hidden-index', 'azito-hidden-index.lock', 'azito-hidden-index-0123456789abcdef', 'azito-hidden-index-0123456789abcdef.lock'];
    // Names near AZITO's that it never gives.
    const theirs = ['azito-hidden-index-old.lock', 'azito-hidden-index.bak', 'azito-hidden-index-0123456789abcdef.txt', 'azito-hidden-index-notes'];
    const folder = 'azito-hidden-index-fedcba9876543210';
    for (const name of [...ours, ...theirs, fresh, `${folder}/kept`]) write(made.dir, { [`.git/${name}`]: '' });
    const long = new Date(Date.now() - 24 * 60 * 60 * 1000);
    for (const name of [...ours, ...theirs, folder]) fs.utimesSync(path.join(made.dir, '.git', name), long, long);

    expect(await takeIn(made)).toBe('merged');
    expect(hiddenIndexes(made.dir)).toEqual([...theirs, fresh, folder].sort());
  });

  it('looks past a folder the parent made a file of', async () => {
    const made = repository({
      base: { 'd/sub/a': LINES },
      parent: (dir) => {
        fs.rmSync(path.join(dir, 'd'), { recursive: true });
        write(dir, { d: 'now a file\n' });
      },
      child: (dir) => write(dir, { 'd/sub/new': 'child\n' }),
    });

    await expect(new GitMerge(transport, made.dir, hooks).atRisk(made.into, made.from)).resolves.toBeInstanceOf(Array);
    expect(read(made.dir, 'd')).toBe('now a file\n');
  });

  it('takes in the removal of a file the parent stopped tracking and kept, which stays', async () => {
    const made = repository({
      base: { 'kept.txt': LINES, x: 'x' },
      child: (dir) => void git(dir, 'rm', '-q', 'kept.txt'),
    });
    // Not in the story: its commit would take the file in again (`add -A`).
    git(made.dir, 'rm', '-q', '--cached', 'kept.txt');
    git(made.dir, 'commit', '-q', '-m', 'untrack');
    const into = git(made.dir, 'rev-parse', 'HEAD').trim();

    // As it is on the disk: git may have checked it out with other line ends.
    const before = read(made.dir, 'kept.txt');

    expect(before).not.toBeNull();
    expect(await takeIn({ ...made, into })).toBe('merged');
    expect(read(made.dir, 'kept.txt')).toBe(before);
  });
});

/** Numbers from a seed, the same on every run. */
function dice(seed: number): (n: number) => number {
  let state = seed * 2654435761 % 4294967296 || 1;
  return (n) => {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    return state % n;
  };
}

const PATHS = ['a', 'b', 'd/a', 'd/b', 'e/a', 'e/b', 'f', 'f/a', 'g'];
const BASE = ['a', 'b', 'd/a', 'd/b'];

/** Some renames, removals, additions, edits and moved folders; a step that does not fit the tree is left out. */
function change(dir: string, roll: (n: number) => number, side: string): void {
  const attempt = (work: () => void): void => {
    try {
      work();
    } catch {
      // The tree has no room for this one.
    }
  };
  for (let step = 0; step < 1 + roll(3); step++) {
    const [one, two] = [PATHS[roll(PATHS.length)], PATHS[roll(PATHS.length)]];
    const kind = roll(5);
    if (kind === 0) attempt(() => move(dir, one, two));
    else if (kind === 1) attempt(() => void git(dir, 'rm', '-q', one));
    else if (kind === 2) attempt(() => write(dir, { [one]: `${side} ${step}\n` }));
    else if (kind === 3) attempt(() => fs.appendFileSync(path.join(dir, one), `${side}\n`));
    else attempt(() => void git(dir, 'mv', 'd', 'e'));
  }
}

describe('merges made at random from fixed seeds', () => {
  it('leave every file of the person\'s as it was, whatever became of the merge', { timeout: 300_000 }, async () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const roll = dice(seed);
      const made = repository({
        base: Object.fromEntries(BASE.map((name) => [name, `${name}\n${LINES}`])),
        child: (dir) => change(dir, roll, 'child'),
        parent: (dir) => change(dir, roll, 'parent'),
      });
      const mine: Files = {};
      for (const name of [...PATHS, `f~${made.from}`, 'f~HEAD']) {
        if (roll(3) !== 0 || read(made.dir, name) !== null) continue;
        // Where a tracked file or a folder is in the way, there is no such file.
        try {
          write(made.dir, { [name]: `mine ${seed}\n` });
        } catch {
          continue;
        }
        mine[name] = `mine ${seed}\n`;
        if (roll(2) === 0) fs.appendFileSync(path.join(made.dir, '.git', 'info', 'exclude'), `/${name}\n`);
      }
      const tracked = git(made.dir, 'ls-files').split('\n').filter(Boolean);
      if (tracked.length > 0 && roll(3) === 0) {
        const name = tracked[roll(tracked.length)];
        git(made.dir, 'update-index', roll(2) === 0 ? '--assume-unchanged' : '--skip-worktree', name);
        mine[name] = `hidden ${seed}\n`;
        write(made.dir, { [name]: mine[name] });
      }

      seen.add(await takeIn(made));

      for (const [name, content] of Object.entries(mine)) expect({ seed, name, content: read(made.dir, name) }).toEqual({ seed, name, content });
    }
    // The seeds reach both a merge that is made and one that is not begun.
    expect([...seen]).toEqual(expect.arrayContaining(['merged', 'risk']));
  });
});
