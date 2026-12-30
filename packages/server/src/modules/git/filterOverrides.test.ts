import { describe, expect, it } from 'vitest';
import { FILTER_CONFIG_PATTERN, filterOverrideArgs } from './filterOverrides';

const listed = (...entries: Array<[string, string]>): string => entries.map(([key, value]) => `${key}\n${value}\0`).join('');
const stop = (name: string, ...keys: Array<'clean' | 'smudge' | 'process'>): string[] => [...keys.flatMap((key) => ['-c', `filter.${name}.${key}=`]), '-c', `filter.${name}.required=false`];

describe('filterOverrideArgs', () => {
  it('leaves Git LFS as `git lfs install` registers it', () => {
    expect(filterOverrideArgs(listed(
      ['filter.lfs.clean', 'git-lfs clean -- %f'],
      ['filter.lfs.smudge', 'git-lfs smudge -- %f'],
      ['filter.lfs.process', 'git-lfs filter-process'],
      ['filter.old.clean', 'git-lfs clean %f'],
      ['filter.old.process', 'git-lfs filter-process --skip'],
    ))).toEqual([]);
  });

  it('allows skip-smudge registrations only on the matching LFS filter key', () => {
    for (const command of ['git-lfs smudge --skip -- %f', 'git-lfs smudge --skip %f']) {
      expect(filterOverrideArgs(listed(['filter.lfs.smudge', command]))).toEqual([]);
    }
    expect(filterOverrideArgs(listed(['filter.lfs.process', 'git-lfs filter-process --skip']))).toEqual([]);
    expect(filterOverrideArgs(listed(['filter.lfs.clean', 'git-lfs smudge --skip -- %f']))).toEqual(stop('lfs', 'clean'));
    expect(filterOverrideArgs(listed(['filter.lfs.smudge', 'git-lfs clean -- %f']))).toEqual(stop('lfs', 'smudge'));
  });

  it('stops every other command, an LFS look-alike included', () => {
    expect(filterOverrideArgs(listed(['filter.a.clean', 'git-lfs clean -- %f; evil'], ['filter.b.c.process', 'evil']))).toEqual([...stop('a', 'clean'), ...stop('b.c', 'process')]);
  });

  it('stops a name as soon as one of its values is another command', () => {
    expect(filterOverrideArgs(listed(['filter.lfs.clean', 'evil'], ['filter.lfs.clean', 'git-lfs clean -- %f']))).toEqual(stop('lfs', 'clean'));
    expect(filterOverrideArgs(listed(['filter.lfs.clean', 'git-lfs clean -- %f'], ['filter.lfs.process', 'evil']))).toEqual(stop('lfs', 'clean', 'process'));
  });

  it('stops a key with no value, and has nothing to say of an empty list', () => {
    expect(filterOverrideArgs('filter.x.clean\0')).toEqual(stop('x', 'clean'));
    expect(filterOverrideArgs('')).toEqual([]);
  });

  it('refuses a name it cannot pass on', () => {
    expect(() => filterOverrideArgs(listed(['filter.a=b.clean', 'evil']))).toThrow('its name holds a "="');
    expect(() => filterOverrideArgs(listed(['filter.a\nb.clean', 'evil']))).toThrow();
  });

  it('stops Git LFS too when an LFS extension is registered, since Git LFS starts its program', () => {
    const lfs: Array<[string, string]> = [['filter.lfs.clean', 'git-lfs clean -- %f'], ['filter.lfs.process', 'git-lfs filter-process']];
    expect(filterOverrideArgs(listed(...lfs, ['lfs.extension.x.clean', 'evil %f']))).toEqual(stop('lfs', 'clean', 'process'));
    expect(filterOverrideArgs(listed(['lfs.extension.x.clean', 'evil'], ...lfs))).toEqual(stop('lfs', 'clean', 'process'));
    expect(new RegExp(FILTER_CONFIG_PATTERN).test('lfs.extension.x.clean')).toBe(true);
    expect(new RegExp(FILTER_CONFIG_PATTERN).test('lfs.url')).toBe(false);
  });

  it('refuses a name whose bytes were not UTF-8, whatever its command', () => {
    expect(() => filterOverrideArgs(listed(['filter.a\uFFFD.clean', 'evil']))).toThrow('not valid UTF-8');
    expect(() => filterOverrideArgs(listed(['filter.a\uFFFD.clean', 'git-lfs clean -- %f']))).toThrow('not valid UTF-8');
  });
});
