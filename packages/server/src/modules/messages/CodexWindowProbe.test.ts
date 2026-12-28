import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PaneHandle, PaneOrdinal } from '@azito/shared';
import type { ProcessEntry } from '../../shared/os/processList';
import type { ServerConfig } from '../servers/Server';
import type { Window } from '../windows/Window';
import {
  codexDescendantPids, createCodexWindowProbe, readProcOpenFiles,
  type CodexWindowInspector, type CodexWindowInspection, type CodexWindowProbeDeps, type OpenCodexFiles,
} from './CodexWindowProbe';

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';
const THREAD_C = '33333333-3333-4333-8333-333333333333';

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

function rolloutPath(id: string): string {
  return `/codex/sessions/2026/12/28/rollout-2026-12-28T00-00-00-${id}.jsonl`;
}

function makeProbe(options: {
  platform?: NodeJS.Platform;
  window?: Window | null;
  server?: ServerConfig | null;
  driver?: Partial<Driver>;
  processes?: ProcessEntry[] | (() => Promise<ProcessEntry[]>);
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

  it('reads the open rollouts of every codex process under the first pane, once per file, ignoring deleted and other files', async () => {
    const openByPid = new Map<number, string[]>([
      [120, [rolloutPath(THREAD_A), '/tmp/notes.txt', `${rolloutPath(THREAD_C)} (deleted)`]],
      [122, [rolloutPath(THREAD_B), rolloutPath(THREAD_A)]],
    ]);
    const probe = makeProbe({
      // 150 is a codex under pane 100 but started before it (pid reuse); 200 is not a descendant.
      processes: [
        proc(100, 1, '-bash'),
        proc(150, 100, 'codex', { executable: '/usr/bin/codex', startMs: 500 }),
        proc(120, 100, 'codex', { executable: '/usr/local/bin/codex', startMs: 1100 }),
        proc(121, 120, '/bin/sh -c helper', { startMs: 1200 }),
        proc(122, 121, 'node /home/u/.npm/@openai/codex/bin/codex.js', { startMs: 1300 }),
        proc(200, 999, 'codex', { executable: '/usr/bin/codex' }),
      ],
      readOpenFiles: async (pid) => ({ kind: 'ok', paths: openByPid.get(pid) ?? [] }),
      statRolloutFile: async (file) => (file === rolloutPath(THREAD_A) ? 300 : file === rolloutPath(THREAD_B) ? 200 : 100),
    });
    expect(await probe.inspect(80)).toEqual({
      kind: 'running',
      rollouts: [
        { sessionId: THREAD_A, file: rolloutPath(THREAD_A), mtimeMs: 300 },
        { sessionId: THREAD_B, file: rolloutPath(THREAD_B), mtimeMs: 200 },
      ],
    });
    expect(probe.readPids.sort()).toEqual([120, 122]);
    expect(probe.statFiles.sort()).toEqual([rolloutPath(THREAD_A), rolloutPath(THREAD_B)]);
  });

  it('answers not_running when codex ended before its open files were read, and keeps the remaining process\'s rollouts otherwise', async () => {
    const allGone = makeProbe({
      processes: [proc(100, 1, 'bash'), proc(120, 100, 'codex')],
      readOpenFiles: async () => ({ kind: 'gone' }),
    });
    expect(await allGone.inspect(80)).toEqual({ kind: 'not_running' });

    const oneGone = makeProbe({
      processes: [proc(100, 1, 'bash'), proc(120, 100, 'codex'), proc(121, 100, 'codex')],
      readOpenFiles: async (pid) => (pid === 120 ? { kind: 'gone' } : { kind: 'ok', paths: [rolloutPath(THREAD_A)] }),
    });
    expect(await oneGone.inspect(80)).toEqual({
      kind: 'running', rollouts: [{ sessionId: THREAD_A, file: rolloutPath(THREAD_A), mtimeMs: 1000 }],
    });
  });

  it('answers unverified when open files or a rollout stat cannot be read, and skips a rollout that vanished', async () => {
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
    expect(await vanished.inspect(80)).toEqual({ kind: 'running', rollouts: [] });
  });
});

describe('codexDescendantPids', () => {
  it('finds codex among the root and its descendants, skipping impossible parent edges', () => {
    const entries = [
      proc(1, 0, 'init'),
      proc(10, 1, 'codex'),
      proc(11, 10, 'node /x/@openai/codex/bin/codex.js'),
      proc(12, 11, 'bash'),
      proc(13, 10, 'codex', { startMs: 500 }),
      proc(14, 1, 'claude'),
    ];
    expect(codexDescendantPids(entries, 10)).toEqual([10, 11]);
    expect(codexDescendantPids(entries, 14)).toEqual([]);
  });
});

describe.skipIf(process.platform !== 'linux')('readProcOpenFiles', () => {
  it('reads the open files of this process, ignores an unlinked file, and reports a missing process as gone', async () => {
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
      if (after.kind === 'ok') {
        expect(after.paths).not.toContain(real);
        expect(after.paths.some((entry) => entry.endsWith(' (deleted)'))).toBe(false);
      }

      expect((await readProcOpenFiles(2 ** 30)).kind).toBe('gone');
    } finally {
      fs.closeSync(fd);
    }
  });
});
