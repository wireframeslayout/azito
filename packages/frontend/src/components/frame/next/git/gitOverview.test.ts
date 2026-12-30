import { describe, expect, it } from 'vitest';
import { serverPathApi } from '../../../../lib/serverPath';
import { changedFiles, isDefaultBranch, isWebUrl, isWorktreePlace, mergeBaseOf, pickPull, repositoryOf, type ProjectServer, type Pull, type Run } from './gitOverview';

const api = serverPathApi('linux');
const run = (over: Partial<Run>) => ({ serverName: 'local', worktreePath: '/work', baseBranch: 'mission', ...over }) as Run;
const row = (branch: string | null, distributionRepositoryId: number | null = null) => ({ branch, distributionRepositoryId }) as ProjectServer;
const pull = (number: number, over: Partial<Pull> = {}) =>
  ({ number, headBranch: 'feat', fromFork: false, state: 'closed', createdAt: `2026-01-0${number}T00:00:00Z`, ...over }) as Pull;

describe('the merge base', () => {
  it.each([
    ['the latest run, of this place', [run({ baseBranch: 'old' }), run({})], row('main'), 'mission'],
    ['the project, where the latest run was elsewhere', [run({}), run({ worktreePath: '/other' })], row('main'), 'main'],
    ['the project, where the run was on another server', [run({ serverName: 'other' })], row('main'), 'main'],
    ['the project, where the run has none', [run({ baseBranch: null })], row('main'), 'main'],
    ['nothing', [], row(null), null],
    ['nothing, without a row', [], undefined, null],
  ])('is of %s', (_name, runs, server, expected) => {
    expect(mergeBaseOf(runs, server, 'local', '/work', api)).toBe(expected);
  });
});

describe('the pull request of a branch', () => {
  it('is the open one before a newer closed one, else the newest', () => {
    expect(pickPull([pull(1, { state: 'open' }), pull(2)], 'feat')).toMatchObject({ number: 1 });
    expect(pickPull([pull(1), pull(2, { state: 'merged' })], 'feat')).toMatchObject({ number: 2 });
    expect(pickPull([pull(1, { headBranch: 'x' })], 'feat')).toBeNull();
  });

  it('is never one of a fork, and says when the provider did not say where the head is', () => {
    expect(pickPull([pull(1, { fromFork: true, state: 'open' })], 'feat')).toBeNull();
    expect(pickPull([pull(1, { fromFork: null })], 'feat')).toBe('unknownHead');
    expect(pickPull([pull(1, { fromFork: null, state: 'open' }), pull(2)], 'feat')).toMatchObject({ number: 2 });
  });

  it('is asked of the distribution repository, else the first; a missing one is not replaced', () => {
    const repositories = [{ id: 1 }, { id: 2 }];
    expect(repositoryOf(repositories, row(null, 2))).toEqual({ id: 2 });
    expect(repositoryOf(repositories, row(null))).toEqual({ id: 1 });
    expect(repositoryOf(repositories, row(null, 9))).toBeNull();
    expect(repositoryOf([], undefined)).toBeNull();
  });

  it('is not searched for a default branch, and only a web address is opened', () => {
    expect(['main', 'master', 'develop'].every((branch) => isDefaultBranch(branch, 'develop'))).toBe(true);
    expect(isDefaultBranch('feat', null)).toBe(false);
    expect(isWebUrl('https://example.com/pull/1')).toBe(true);
    expect(isWebUrl('javascript:alert(1)')).toBe(false);
  });
});

describe('the changed files', () => {
  const file = (name: string, group?: 'untracked' | 'unstaged') => ({ file: name, status: 'A' as const, additions: 1, deletions: 0, hunks: [], isBinary: false, group });

  it('keeps every entry, also two of one path, and marks the untracked ones', () => {
    expect(changedFiles([file('a'), file('a', 'untracked')]).map((f) => [f.file, f.untracked])).toEqual([['a', false], ['a', true]]);
  });

  it('is of a working tree beside the working folder only when the path differs from it', () => {
    const at = (workingDirectory: string | null) => ({ workingDirectory }) as ProjectServer;
    expect(isWorktreePlace(at('/work/'), '/work', api)).toBe(false);
    expect(isWorktreePlace(at('/work'), '/work/.worktrees/w1', api)).toBe(true);
    expect(isWorktreePlace(at(null), '/work', api)).toBe(true);
  });
});
