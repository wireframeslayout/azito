import { describe, expect, it } from 'vitest';
import { containsTaskWorktreeStatusPath, createTaskWorktreeStatusPathMatcher, normalizeGitPath } from './gitPath';

describe('normalizeGitPath', () => {
  it('turns what git for Windows prints into the host spelling', () => {
    expect(normalizeGitPath('win32', 'C:/Users/me/repo')).toBe('C:\\Users\\me\\repo');
    expect(normalizeGitPath('win32', 'C:/Users/me/repo\r\n')).toBe('C:\\Users\\me\\repo');
    expect(normalizeGitPath('win32', 'D:/work/日本語 dir/repo\n')).toBe('D:\\work\\日本語 dir\\repo');
    expect(normalizeGitPath('win32', '//srv/share/repo')).toBe('\\\\srv\\share\\repo');
    expect(normalizeGitPath('win32', 'C:/')).toBe('C:\\');
  });

  it('leaves a path already in the host spelling alone', () => {
    expect(normalizeGitPath('win32', 'C:\\Users\\me\\repo')).toBe('C:\\Users\\me\\repo');
  });

  it('keeps an empty output empty', () => {
    expect(normalizeGitPath('win32', '')).toBe('');
    expect(normalizeGitPath('win32', '\r\n')).toBe('');
    expect(normalizeGitPath('linux', '\n')).toBe('');
  });

  it('on POSIX removes only the LF: a trailing CR belongs to the name', () => {
    expect(normalizeGitPath('linux', '/tmp/repo\r\n')).toBe('/tmp/repo\r');
  });

  it('keeps a POSIX path as git printed it, minus the line break', () => {
    expect(normalizeGitPath('linux', '/home/me/my repo\n')).toBe('/home/me/my repo');
    expect(normalizeGitPath('darwin', '/Users/me/リポジトリ')).toBe('/Users/me/リポジトリ');
  });
});

describe('createTaskWorktreeStatusPathMatcher', () => {
  const isTaskWorktreeStatusPath = (platform: 'linux' | 'win32', root: string, path: string, registered: string[]): boolean => (
    createTaskWorktreeStatusPathMatcher(platform, root, registered)(path)
  );

  it('does not hide changes when the repository being read is itself a task worktree', () => {
    const root = '/repo/.worktrees/g2-12';
    const registered = [root];
    expect(isTaskWorktreeStatusPath('linux', root, 'changed.ts', registered)).toBe(false);
    expect(isTaskWorktreeStatusPath('linux', root, 'src/changed.ts', registered)).toBe(false);
    expect(isTaskWorktreeStatusPath('win32', 'C:\\repo\\.worktrees\\g2-12', 'src\\changed.ts', ['C:\\repo\\.worktrees\\g2-12'])).toBe(false);
  });

  it('takes a folder spelled in another case for the same on Windows only', () => {
    expect(isTaskWorktreeStatusPath('win32', 'C:\\repo', '.WORKTREES/G2-12/file.ts', ['c:\\Repo\\.worktrees\\g2-12'])).toBe(true);
    expect(isTaskWorktreeStatusPath('win32', 'C:\\repo', '.WORKTREES/G2-123/file.ts', ['c:\\Repo\\.worktrees\\g2-12'])).toBe(false);
    expect(isTaskWorktreeStatusPath('linux', '/repo', '.WORKTREES/G2-12/file.ts', ['/repo/.worktrees/g2-12'])).toBe(false);
  });

  it('hides only registered worktree paths and recognizes their summarized parent', () => {
    const root = '/repo';
    const registered = ['/repo/.worktrees/g2-12'];
    expect(isTaskWorktreeStatusPath('linux', root, '.worktrees/g2-12/file.ts', registered)).toBe(true);
    expect(isTaskWorktreeStatusPath('linux', root, '.worktrees/notes.txt', registered)).toBe(false);
    expect(isTaskWorktreeStatusPath('linux', root, '.worktrees/custom/file.ts', registered)).toBe(false);
    expect(isTaskWorktreeStatusPath('linux', root, '.worktrees', registered)).toBe(false);
    expect(containsTaskWorktreeStatusPath('linux', root, '.worktrees', registered)).toBe(true);
    expect(containsTaskWorktreeStatusPath('linux', root, '.worktrees/g2-12', registered)).toBe(false);
  });
});
