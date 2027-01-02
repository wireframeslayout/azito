import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node-pty', () => ({ spawn: vi.fn() }));

import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { toHostProfile } from '../../shared/os/hostProfile';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { LocalTransport } from '../servers/transport/LocalTransport';
import { dropIfEmpty } from './leftoverBranch';

let repo: string;
const git = (...args: string[]): string => execFileSync(
  'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo, encoding: 'utf8', stdio: 'pipe' },
);
const hostEnv = resolveCurrentHostEnv();
const transport = new LocalTransport(
  { bin: 'tmux', baseArgs: [] } as never, 'http://hub', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), toHostProfile(hostEnv.platform, hostEnv.arch),
);
const drop = (branch: string) => dropIfEmpty(transport, repo, branch, 'main');
const exists = (branch: string): boolean => git('branch', '--list', branch).trim() !== '';

beforeEach(() => {
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-drop-')));
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'init');
  git('branch', 'task/left');
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe('dropping a branch that was left', () => {
  it('drops one with no commit of its own', async () => {
    await expect(drop('task/left')).resolves.toBe(true);
    expect(exists('task/left')).toBe(false);
  });

  it.each([
    ['a commit of its own', () => {
      git('switch', 'task/left');
      git('commit', '--allow-empty', '-m', 'work');
      git('switch', 'main');
    }],
    ['a worktree that has it checked out', () => { git('worktree', 'add', path.join(repo, 'beside'), 'task/left'); }],
    ['a copy of it sent to origin', () => { git('update-ref', 'refs/remotes/origin/task/left', 'HEAD'); }],
  ])('keeps one with %s', async (_what, make) => {
    make();
    await expect(drop('task/left')).resolves.toBe(false);
    expect(exists('task/left')).toBe(true);
  });
});
