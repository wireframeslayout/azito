import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveCurrentHostEnv } from '../../shared/os/hostEnv';
import { TaskTempFiles } from '../../shared/os/taskTempFiles';
import { WorktreeServiceFactory } from '../git/WorktreeServiceFactory';
import { TransportFactory } from '../servers/transport/TransportFactory';
import { StartFolders } from './StartFolders';
import { StartLocationPolicy } from './StartLocationPolicy';

let dir: string;
beforeEach(() => { dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'azito-start-folders-'))); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', ...args], { cwd });

it('offers the same part of the repository in each worktree when a part of it is registered', async () => {
  const repo = path.join(dir, 'repo');
  const part = path.join(repo, 'packages', 'app');
  mkdirSync(part, { recursive: true });
  writeFileSync(path.join(part, 'a.txt'), 'a');
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'x');
  git(repo, 'worktree', 'add', '-q', '-b', 'side', path.join(dir, 'side'));
  const hostEnv = resolveCurrentHostEnv();
  const transportFactory = new TransportFactory('http://localhost:0', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), null as never);
  const worktreeServiceFactory = new WorktreeServiceFactory();
  const locations = new StartLocationPolicy({
    serverRepo: { findByName: () => ({ name: 'local', type: 'local', isolationIntent: false, hostProfile: null, muxRuntime: 'system', defaultMux: 'tmux' }) } as never,
    projectServerRepo: { find: () => ({ workingDirectory: part }) } as never,
    transportFactory, worktreeServiceFactory,
  });

  const folders = await new StartFolders({ locations, transportFactory, worktreeServiceFactory, assertServerReady: async () => {} }).list(1, 'local');

  expect(folders).toEqual([
    { cwd: part, branch: expect.any(String), isProjectFolder: true },
    { cwd: path.join(dir, 'side', 'packages', 'app'), branch: 'side', isProjectFolder: false },
  ]);
});
