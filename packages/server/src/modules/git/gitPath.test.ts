import { describe, expect, it } from 'vitest';
import { isTaskWorktreePathOrChild, isTaskWorktreeStatusPath, normalizeGitPath } from './gitPath';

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

describe('isTaskWorktreePathOrChild', () => {
  it('recognizes the AZITO task worktree convention at any depth and on Windows', () => {
    expect(isTaskWorktreePathOrChild('linux', '/repo/project/.worktrees/g2-12')).toBe(true);
    expect(isTaskWorktreePathOrChild('linux', '/repo/project/.worktrees/task-12/src/file.ts')).toBe(true);
    expect(isTaskWorktreePathOrChild('win32', 'C:\\repo\\project\\.worktrees\\g3-12\\src\\file.ts')).toBe(true);
    expect(isTaskWorktreePathOrChild('win32', 'C:/repo/.worktrees/g3-12/file')).toBe(true);
  });

  it('does not classify a tracked .worktrees file or unrelated worktree names', () => {
    expect(isTaskWorktreePathOrChild('linux', '/repo/.worktrees')).toBe(false);
    expect(isTaskWorktreePathOrChild('linux', '/repo/.worktrees/notes.txt')).toBe(false);
    expect(isTaskWorktreePathOrChild('linux', '/repo/.worktrees/custom')).toBe(false);
  });
});

describe('isTaskWorktreeStatusPath', () => {
  it('does not hide changes when the repository being read is itself a task worktree', () => {
    const root = '/repo/.worktrees/g2-12';
    const registered = [root];
    expect(isTaskWorktreeStatusPath('linux', root, 'changed.ts', registered)).toBe(false);
    expect(isTaskWorktreeStatusPath('linux', root, 'src/changed.ts', registered)).toBe(false);
    expect(isTaskWorktreeStatusPath('win32', 'C:\\repo\\.worktrees\\g2-12', 'src\\changed.ts', ['C:\\repo\\.worktrees\\g2-12'])).toBe(false);
  });
});
