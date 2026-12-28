import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaneHandle, PaneOrdinal } from '@azito/shared';
import type { ProcessEntry } from '../../shared/os/processList';
import type { ServerConfig } from '../servers/Server';
import type { Window } from '../windows/Window';
import {
  createCodexWindowProbe, readProcOpenFiles,
  type CodexWindowInspector, type CodexWindowInspection, type CodexWindowProbeDeps, type OpenCodexFiles,
} from './CodexWindowProbe';
import { codexRole, readProcArguments, type ProcessArguments } from './codexProcess';

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';
const THREAD_C = '33333333-3333-4333-8333-333333333333';
const NPM_CODEX = 'node /home/u/.npm/@openai/codex/bin/codex.js';

type Driver = ReturnType<CodexWindowProbeDeps['mux']['resolve']>;

const server: ServerConfig = { name: 'local', type: 'local', defaultMux: 'tmux' } as ServerConfig;
const windowRow: Window = { id: 80, serverName: 'local', tmuxTarget: 'main:win' } as Window;

let temp: string | null = null;

afterEach(() => {
  if (temp !== null) {
    fs.rmSync(temp, { recursive: true, force: true });
    temp = null;
  }
});

function proc(
  pid: number, ppid: number, commandLine: string,
  options: { executable?: string | null; startMs?: number | null } = {},
): ProcessEntry {
  return {
    pid,
    ppid,
    startMs: options.startMs === undefined ? 1000 : options.startMs,
    executable: options.executable === undefined ? null : options.executable,
    commandLine,
    rssBytes: null,
  };
}

/** The arguments of a process whose command line has no argument with a space in it. */
function argumentsIn(processes: ProcessEntry[], pid: number): ProcessArguments {
  const entry = processes.find((candidate) => candidate.pid === pid);
  return entry ? { kind: 'ok', argv: entry.commandLine.split(' ') } : { kind: 'gone' };
}

function rolloutPath(id: string): string {
  return `/codex/sessions/2026/12/28/rollout-2026-12-28T00-00-00-${id}.jsonl`;
}

function makeProbe(options: {
  platform?: NodeJS.Platform;
  window?: Window | null;
  server?: ServerConfig | null;
  driver?: Partial<Driver>;
  processes?: ProcessEntry[] | (() => Promise<ProcessEntry[]>);
  readArguments?: (pid: number) => Promise<ProcessArguments>;
  readOpenFiles?: (pid: number) => Promise<OpenCodexFiles>;
  statRolloutFile?: (file: string) => Promise<number | null>;
} = {}): {
  inspect: CodexWindowInspector;
  readPids: number[];
  statFiles: string[];
  peek: () => CodexWindowInspection;
} {
  const readPids: number[] = [];
  const statFiles: string[] = [];
  let last: CodexWindowInspection = { kind: 'unverified' };
  const readOpenFiles = options.readOpenFiles ?? (async () => ({ kind: 'ok', paths: [] }));
  const statRolloutFile = options.statRolloutFile ?? (async () => 1000);
  const driver: Driver = {
    windowExists: async () => true,
    listPanesByRef: async () => [{ ordinal: 1 as PaneOrdinal, handle: 'pane-1' as PaneHandle }],
    panePidByHandle: async () => 100,
    ...options.driver,
  };
  const processes = options.processes ?? [proc(100, 1, 'bash')];
  const inspect = createCodexWindowProbe({
    platform: options.platform ?? 'linux',
    findWindow: () => (options.window === undefined ? windowRow : (options.window ?? undefined)),
    findServer: () => (options.server === undefined ? server : options.server),
    mux: { resolve: () => driver },
    listProcesses: async () => (typeof processes === 'function' ? processes() : processes),
    readArguments: options.readArguments ?? (async (pid) => argumentsIn(typeof processes === 'function' ? [] : processes, pid)),
    readOpenFiles: async (pid) => {
      readPids.push(pid);
      return readOpenFiles(pid);
    },
    statRolloutFile: async (file) => {
      statFiles.push(file);
      return statRolloutFile(file);
    },
  });
  return {
    inspect: async (windowId) => {
      last = await inspect(windowId);
      return last;
    },
    readPids,
    statFiles,
    peek: () => last,
  };
}

describe('createCodexWindowProbe', () => {
  it('answers not_running when the window is gone or no codex runs under its first pane', async () => {
    const gone = makeProbe({ driver: { windowExists: async () => false } });
    expect(await gone.inspect(80)).toEqual({ kind: 'not_running' });
    expect(gone.readPids).toEqual([]);

    const noCodex = makeProbe({
      processes: [proc(100, 1, '-bash'), proc(101, 100, 'bash'), proc(102, 101, 'git status')],
    });
    expect(await noCodex.inspect(80)).toEqual({ kind: 'not_running' });
    expect(noCodex.readPids).toEqual([]);
  });

  it('answers unverified when the window, server, mux, pane or process list cannot be inspected', async () => {
    expect(await makeProbe({ platform: 'darwin' }).inspect(80)).toEqual({ kind: 'unverified' });
    expect(await makeProbe({ window: null }).inspect(80)).toEqual({ kind: 'unverified' });
    expect(await makeProbe({ server: null }).inspect(80)).toEqual({ kind: 'unverified' });
    expect(await makeProbe({ server: { ...server, type: 'agent' } }).inspect(80)).toEqual({ kind: 'unverified' });
    expect(await makeProbe({ driver: { windowExists: async () => { throw new Error('down'); } } }).inspect(80)).toEqual({ kind: 'unverified' });
    expect(await makeProbe({ driver: { listPanesByRef: async () => { throw new Error('down'); } } }).inspect(80)).toEqual({ kind: 'unverified' });
    expect(await makeProbe({ driver: { listPanesByRef: async () => [{ ordinal: 2 as PaneOrdinal, handle: 'pane-2' as PaneHandle }] } }).inspect(80))
      .toEqual({ kind: 'unverified' });
    expect(await makeProbe({ driver: { panePidByHandle: async () => null } }).inspect(80)).toEqual({ kind: 'unverified' });
    expect(await makeProbe({ processes: async () => { throw new Error('ps failed'); } }).inspect(80)).toEqual({ kind: 'unverified' });
    expect(await makeProbe({ processes: [] }).inspect(80)).toEqual({ kind: 'unverified' });
  });

  it('reads only the first codex process under the first pane and does not look below it', async () => {
    const openByPid = new Map<number, string[]>([
      [120, [rolloutPath(THREAD_A), '/tmp/notes.txt', rolloutPath(THREAD_A)]],
      [122, [rolloutPath(THREAD_B)]],
    ]);
    const probe = makeProbe({
      // 150 started before the pane (pid reuse); 200 is not a descendant. 122 is `codex exec` run from a shell
      // below the window's own codex and opens its own rollout; it must not be inspected.
      processes: [
        proc(100, 1, '-bash'),
        proc(150, 100, 'codex', { executable: '/usr/bin/codex', startMs: 500 }),
        proc(120, 100, 'codex', { executable: '/usr/local/bin/codex', startMs: 1100 }),
        proc(121, 120, '/bin/sh -c helper', { startMs: 1200 }),
        proc(122, 121, 'codex exec "hello"', { executable: '/usr/local/bin/codex', startMs: 1300 }),
        proc(200, 999, 'codex', { executable: '/usr/bin/codex' }),
      ],
      readOpenFiles: async (pid) => ({ kind: 'ok', paths: openByPid.get(pid) ?? [] }),
      statRolloutFile: async () => 300,
    });
    expect(await probe.inspect(80)).toEqual({
      kind: 'running',
      rollouts: [{ sessionId: THREAD_A, file: rolloutPath(THREAD_A), mtimeMs: 300 }],
    });
    expect(probe.readPids).toEqual([120]);
    expect(probe.statFiles).toEqual([rolloutPath(THREAD_A)]);
  });

  it('treats an npm codex launcher and its direct body as one process, stopping before their descendants and app-server', async () => {
    const openByPid = new Map<number, string[]>([
      [120, [rolloutPath(THREAD_A)]],
      [121, [rolloutPath(THREAD_B), rolloutPath(THREAD_A)]],
      [123, [rolloutPath(THREAD_C)]],
      [124, [`${rolloutPath(THREAD_C)}-app-server`]],
    ]);
    const probe = makeProbe({
      processes: [
        proc(100, 1, '-bash'),
        proc(120, 100, NPM_CODEX),
        proc(121, 120, 'codex', { executable: '/home/u/.npm/@openai/codex/bin/codex' }),
        proc(122, 121, '/bin/sh -c helper'),
        proc(123, 122, 'codex exec "hello"', { executable: '/home/u/.npm/@openai/codex/bin/codex' }),
        proc(124, 121, 'codex app-server --listen stdio://'),
      ],
      readOpenFiles: async (pid) => ({ kind: 'ok', paths: openByPid.get(pid) ?? [] }),
      statRolloutFile: async (file) => (file === rolloutPath(THREAD_A) ? 300 : 200),
    });
    expect(await probe.inspect(80)).toEqual({
      kind: 'running',
      rollouts: [
        { sessionId: THREAD_A, file: rolloutPath(THREAD_A), mtimeMs: 300 },
        { sessionId: THREAD_B, file: rolloutPath(THREAD_B), mtimeMs: 200 },
      ],
    });
    expect(probe.readPids).toEqual([120, 121]);
    expect(probe.statFiles).toEqual([rolloutPath(THREAD_A), rolloutPath(THREAD_B)]);
  });

  it('does not count codex app-server as the window\'s codex and keeps searching a sibling branch', async () => {
    const appServerOnly = makeProbe({
      processes: [
        proc(100, 1, '-bash'),
        proc(120, 100, 'codex app-server --listen stdio://'),
        proc(121, 120, 'codex'),
      ],
      readOpenFiles: async () => ({ kind: 'ok', paths: [rolloutPath(THREAD_A)] }),
    });
    // Not "no Codex": the recorded conversation must not be taken for the one that is running.
    expect(await appServerOnly.inspect(80)).toEqual({ kind: 'unverified' });
    expect(appServerOnly.readPids).toEqual([]);

    const withRealCodex = makeProbe({
      processes: [
        proc(100, 1, '-bash'),
        proc(120, 100, 'codex app-server --listen stdio://'),
        proc(121, 100, 'codex', { executable: '/usr/local/bin/codex' }),
      ],
      readOpenFiles: async () => ({ kind: 'ok', paths: [rolloutPath(THREAD_A)] }),
    });
    expect(await withRealCodex.inspect(80)).toEqual({
      kind: 'running', rollouts: [{ sessionId: THREAD_A, file: rolloutPath(THREAD_A), mtimeMs: 1000 }],
    });
    expect(withRealCodex.readPids).toEqual([121]);
  });

  it('answers not_running when codex ended before its open files were read, and keeps the remaining process\'s rollouts otherwise', async () => {
    const allGone = makeProbe({
      processes: [proc(100, 1, 'bash'), proc(120, 100, 'codex')],
      readOpenFiles: async () => ({ kind: 'gone' }),
    });
    expect(await allGone.inspect(80)).toEqual({ kind: 'not_running' });

    const oneGone = makeProbe({
      processes: [proc(100, 1, 'bash'), proc(120, 100, NPM_CODEX), proc(121, 120, 'codex')],
      readOpenFiles: async (pid) => (pid === 120 ? { kind: 'gone' } : { kind: 'ok', paths: [rolloutPath(THREAD_A)] }),
    });
    expect(await oneGone.inspect(80)).toEqual({
      kind: 'running', rollouts: [{ sessionId: THREAD_A, file: rolloutPath(THREAD_A), mtimeMs: 1000 }],
    });
  });

  it('answers unverified when open files or stat cannot be read, or a rollout vanished or is deleted', async () => {
    const unreadable = makeProbe({
      processes: [proc(100, 1, 'bash'), proc(120, 100, 'codex')],
      readOpenFiles: async () => ({ kind: 'unverified' }),
    });
    expect(await unreadable.inspect(80)).toEqual({ kind: 'unverified' });

    const statFails = makeProbe({
      processes: [proc(100, 1, 'bash'), proc(120, 100, 'codex')],
      readOpenFiles: async () => ({ kind: 'ok', paths: [rolloutPath(THREAD_A)] }),
      statRolloutFile: async () => { throw new Error('EACCES'); },
    });
    expect(await statFails.inspect(80)).toEqual({ kind: 'unverified' });

    const vanished = makeProbe({
      processes: [proc(100, 1, 'bash'), proc(120, 100, 'codex')],
      readOpenFiles: async () => ({ kind: 'ok', paths: [rolloutPath(THREAD_A)] }),
      statRolloutFile: async () => null,
    });
    expect(await vanished.inspect(80)).toEqual({ kind: 'unverified' });

    const deleted = makeProbe({
      processes: [proc(100, 1, 'bash'), proc(120, 100, 'codex')],
      readOpenFiles: async () => ({ kind: 'ok', paths: [`${rolloutPath(THREAD_A)} (deleted)`] }),
      statRolloutFile: async () => 1000,
    });
    expect(await deleted.inspect(80)).toEqual({ kind: 'unverified' });
    expect(deleted.statFiles).toEqual([]);
  });
});

describe('codexRole', () => {
  it.each([
    [['codex'], 'window'],
    [['/usr/local/bin/codex', '--no-daemon', '-c', 'model="o3"'], 'window'],
    [['codex', 'resume', THREAD_A], 'window'],
    [['codex', '-m', 'gpt', 'fork', '--last'], 'window'],
    [['node', '/home/u/.nvm/versions/node/v24/bin/codex', '--no-daemon'], 'window'],
    [['/usr/bin/node', '/x/@openai/codex/bin/codex.js'], 'window'],
    [['codex', 'fix the app-server startup'], 'window'],
    [['codex', '--', 'exec'], 'window'],
    [['codex', 'app-server', '--listen', 'stdio://'], 'other'],
    [['codex', '-c', 'a=b', 'exec', 'hello'], 'other'],
    [['node', '/x/bin/codex', 'app-server', 'daemon'], 'other'],
    [['/bin/bash', '-lc', 'codex --no-daemon; sleep 30'], null],
    [['vim', 'codex'], null],
    [['npm exec @openai/codex', ''], null],
    [['/home/a user/bin/codex'], 'window'],
    [['node', '/opt/azito/azito-supervisor.cjs', '--server', 'local', '--', "codex '--no-daemon'"], null],
    [[], null],
  ])('%j is %s', (argv, role) => {
    expect(codexRole(argv)).toBe(role);
  });
});

describe('the Codex of a window', () => {
  const answer = (processes: ProcessEntry[], argv: Record<number, string[]>) => makeProbe({
    processes,
    readArguments: async (pid) => (argv[pid] ? { kind: 'ok', argv: argv[pid] } : argumentsIn(processes, pid)),
    readOpenFiles: async () => ({ kind: 'ok', paths: [rolloutPath(THREAD_A)] }),
  });

  it('is found below a shell line and a supervisor that only name it', async () => {
    const probe = answer([
      proc(100, 1, 'bash'), proc(110, 100, 'node azito-supervisor.cjs -- codex'), proc(111, 110, 'bash -lc codex'),
      proc(120, 111, 'node /home/u/bin/codex'), proc(121, 120, '/home/u/vendor/codex'),
    ], {
      110: ['node', '/opt/azito-supervisor.cjs', '--', "codex '--no-daemon'"],
      111: ['/bin/bash', '-lc', "codex '--no-daemon'"],
    });
    expect(await probe.inspect(80)).toMatchObject({ kind: 'running' });
    expect(probe.readPids).toEqual([120, 121]);
  });

  it('is found when its prompt names another command', async () => {
    const probe = answer([proc(100, 1, 'bash'), proc(120, 100, 'codex fix the app-server startup')], {
      120: ['codex', 'fix the app-server startup'],
    });
    expect(await probe.inspect(80)).toMatchObject({ kind: 'running' });
    expect(probe.readPids).toEqual([120]);
  });

  it('is not known when the arguments of a process on the way cannot be read', async () => {
    const processes = [proc(100, 1, 'bash'), proc(120, 100, 'codex')];
    const probe = makeProbe({ processes, readArguments: async (pid) => (pid === 120 ? { kind: 'unverified' } : argumentsIn(processes, pid)) });
    expect(await probe.inspect(80)).toEqual({ kind: 'unverified' });
  });

  it('is not started before its pane', async () => {
    const probe = answer([proc(100, 1, 'bash'), proc(120, 100, 'codex', { startMs: 400 })], {});
    expect(await probe.inspect(80)).toEqual({ kind: 'not_running' });
  });
});

describe.skipIf(process.platform !== 'linux')('readProcArguments', () => {
  it('keeps the arguments apart and reports a missing process as gone', async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()', 'two words', '']);
    try {
      await once(child, 'spawn');
      await vi.waitFor(async () => {
        expect(await readProcArguments(child.pid!)).toEqual({ kind: 'ok', argv: [process.execPath, '-e', 'process.stdin.resume()', 'two words', ''] });
      });
    } finally {
      child.kill();
    }
    expect(await readProcArguments(2 ** 30)).toEqual({ kind: 'gone' });
  });
});

describe.skipIf(process.platform !== 'linux')('readProcOpenFiles', () => {
  it('reads the open files of this process, reports an unlinked file with its suffix, and reports a missing process as gone', async () => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-proc-open-'));
    const file = path.join(temp, 'rollout.jsonl');
    fs.writeFileSync(file, '{}\n');
    const fd = fs.openSync(file, 'r');
    const real = fs.realpathSync(file);
    try {
      const before = await readProcOpenFiles(process.pid);
      expect(before.kind).toBe('ok');
      if (before.kind === 'ok') expect(before.paths).toContain(real);

      fs.unlinkSync(file);
      const after = await readProcOpenFiles(process.pid);
      expect(after.kind).toBe('ok');
      if (after.kind === 'ok') expect(after.paths).toContain(`${real} (deleted)`);

      expect((await readProcOpenFiles(2 ** 30)).kind).toBe('gone');
    } finally {
      fs.closeSync(fd);
    }
  });
});
