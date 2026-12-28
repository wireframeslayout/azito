import { readdir, readlink, stat } from 'node:fs/promises';
import { muxRefFromTmuxTarget, type MuxRef, type PaneHandle, type PaneOrdinal } from '@azito/shared';
import { agentProcessArguments, isNpmAgentProcess, matchAgentBinaryName } from '../transcripts/agentProcessDetection';
import { codexSessionIdFromRolloutPath } from '../transcripts/sources/CodexTranscriptSource';
import { startedBeforeParent, type ProcessEntry } from '../../shared/os/processList';
import type { ServerConfig } from '../servers/Server';
import type { Window } from '../windows/Window';

/** One rollout file a running Codex process holds open, with the time it was last written. */
export interface OpenCodexRollout {
  sessionId: string;
  file: string;
  mtimeMs: number;
}

/** What inspecting a window's running Codex processes told us. `running` with no rollouts means Codex is up with no conversation open. */
export type CodexWindowInspection =
  | { kind: 'not_running' }
  | { kind: 'unverified' }
  | { kind: 'running'; rollouts: OpenCodexRollout[] };

export type OpenCodexFiles =
  | { kind: 'ok'; paths: string[] }
  | { kind: 'gone' }
  | { kind: 'unverified' };

export type CodexWindowInspector = (windowId: number) => Promise<CodexWindowInspection>;

export interface CodexWindowProbeDeps {
  /** The hub's OS; only a Linux hub can read `/proc` of its own local windows. */
  platform: NodeJS.Platform;
  findWindow(windowId: number): Window | undefined;
  findServer(serverName: string): ServerConfig | null;
  mux: {
    resolve(server: ServerConfig): {
      windowExists(server: ServerConfig, ref: MuxRef): Promise<boolean>;
      listPanesByRef(server: ServerConfig, ref: MuxRef): Promise<Array<{ ordinal: PaneOrdinal; handle: PaneHandle }>>;
      panePidByHandle(server: ServerConfig, handle: PaneHandle): Promise<number | null>;
    };
  };
  listProcesses(server: ServerConfig): Promise<ProcessEntry[]>;
  /** Defaults to reading `/proc/<pid>/fd` (tests replace this). */
  readOpenFiles?: (pid: number) => Promise<OpenCodexFiles>;
  /** Defaults to `fs.stat().mtimeMs`; null means the file went away (tests replace this). */
  statRolloutFile?: (file: string) => Promise<number | null>;
}

/** Reads the files a process has open from `/proc/<pid>/fd`. A process that ended is `gone`; an unreadable `/proc` is not guessed at. */
export async function readProcOpenFiles(pid: number): Promise<OpenCodexFiles> {
  let entries: string[];
  try {
    entries = await readdir(`/proc/${pid}/fd`);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ESRCH' ? { kind: 'gone' } : { kind: 'unverified' };
  }
  const paths: string[] = [];
  for (const entry of entries) {
    let target: string;
    try {
      target = await readlink(`/proc/${pid}/fd/${entry}`);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ESRCH') continue;
      return { kind: 'unverified' };
    }
    // An unlinked file keeps the old name with ` (deleted)`; the probe treats a rollout path in that state as unknown.
    paths.push(target);
  }
  return { kind: 'ok', paths };
}

async function statRolloutMtime(file: string): Promise<number | null> {
  try {
    const info = await stat(file);
    return info.mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

function isCodexAppServer(entry: ProcessEntry): boolean {
  return agentProcessArguments(entry, 'codex').includes('app-server');
}

/**
 * The window's own Codex process(es), starting from the pane (or the pane itself): the first Codex found in
 * breadth-first order, without looking below it. An npm launcher (`node .../@openai/codex/bin/codex.js`) and its
 * direct Codex child are one process and both are returned; `codex app-server` is not the window's Codex and its
 * subtree is not searched. `codex exec` and other descendants of the window's Codex are never inspected.
 */
export function codexDescendantPids(entries: ProcessEntry[], rootPid: number): number[] {
  const startByPid = new Map(entries.map((entry) => [entry.pid, entry.startMs] as const));
  const childrenByPpid = new Map<number, number[]>();
  for (const entry of entries) {
    if (startedBeforeParent(entry, startByPid)) continue;
    const children = childrenByPpid.get(entry.ppid);
    if (children) children.push(entry.pid);
    else childrenByPpid.set(entry.ppid, [entry.pid]);
  }
  const byPid = new Map(entries.map((entry) => [entry.pid, entry] as const));
  const visited = new Set<number>([rootPid]);
  const queue: number[] = [rootPid];
  for (let index = 0; index < queue.length; index++) {
    const pid = queue[index];
    const entry = byPid.get(pid);
    if (entry !== undefined && matchAgentBinaryName(entry) === 'codex') {
      if (isCodexAppServer(entry)) continue;
      const selected = [pid];
      if (isNpmAgentProcess(entry, 'codex')) {
        for (const childPid of childrenByPpid.get(pid) ?? []) {
          const child = byPid.get(childPid);
          if (child !== undefined && matchAgentBinaryName(child) === 'codex' && !isCodexAppServer(child)) {
            selected.push(childPid);
          }
        }
      }
      return selected;
    }
    for (const childPid of childrenByPpid.get(pid) ?? []) {
      if (visited.has(childPid)) continue;
      visited.add(childPid);
      queue.push(childPid);
    }
  }
  return [];
}

/**
 * Inspects the Codex conversation a local Linux window is running: the first pane's process tree is searched for `codex`,
 * and the rollout files its processes hold open are read. Anything that cannot be read is `unverified`, never guessed.
 */
export function createCodexWindowProbe(deps: CodexWindowProbeDeps): CodexWindowInspector {
  const readOpenFiles = deps.readOpenFiles ?? readProcOpenFiles;
  const statRollout = deps.statRolloutFile ?? statRolloutMtime;
  return async (windowId: number): Promise<CodexWindowInspection> => {
    if (deps.platform !== 'linux') return { kind: 'unverified' };
    const window = deps.findWindow(windowId);
    if (!window) return { kind: 'unverified' };
    const server = deps.findServer(window.serverName);
    if (!server || server.type !== 'local') return { kind: 'unverified' };
    let ref: MuxRef;
    try {
      ref = window.muxRef ?? muxRefFromTmuxTarget(window.tmuxTarget);
    } catch {
      return { kind: 'unverified' };
    }
    let driver: ReturnType<CodexWindowProbeDeps['mux']['resolve']>;
    try {
      driver = deps.mux.resolve(server);
      if (!await driver.windowExists(server, ref)) return { kind: 'not_running' };
    } catch {
      return { kind: 'unverified' };
    }
    let firstPane: { ordinal: PaneOrdinal; handle: PaneHandle } | undefined;
    try {
      firstPane = (await driver.listPanesByRef(server, ref)).find((pane) => pane.ordinal === 1);
    } catch {
      return { kind: 'unverified' };
    }
    if (!firstPane) return { kind: 'unverified' };
    let panePid: number | null;
    try {
      panePid = await driver.panePidByHandle(server, firstPane.handle);
    } catch {
      return { kind: 'unverified' };
    }
    if (panePid === null) return { kind: 'unverified' };
    let processes: ProcessEntry[];
    try {
      processes = await deps.listProcesses(server);
    } catch {
      return { kind: 'unverified' };
    }
    if (!processes.some((entry) => entry.pid === panePid)) return { kind: 'unverified' };
    const codexPids = codexDescendantPids(processes, panePid);
    if (codexPids.length === 0) return { kind: 'not_running' };

    const rollouts = new Map<string, OpenCodexRollout>();
    let livePids = 0;
    for (const pid of codexPids) {
      const open = await readOpenFiles(pid);
      if (open.kind === 'unverified') return { kind: 'unverified' };
      if (open.kind === 'gone') continue;
      livePids++;
      for (const file of open.paths) {
        const deleted = file.endsWith(' (deleted)');
        const actual = deleted ? file.slice(0, -' (deleted)'.length) : file;
        const sessionId = codexSessionIdFromRolloutPath(actual);
        if (sessionId === null || rollouts.has(actual)) continue;
        // An unlinked open rollout or one that vanished before stat cannot be classified: never pick another.
        if (deleted) return { kind: 'unverified' };
        let mtimeMs: number | null;
        try {
          mtimeMs = await statRollout(actual);
        } catch {
          return { kind: 'unverified' };
        }
        if (mtimeMs === null) return { kind: 'unverified' };
        rollouts.set(actual, { sessionId, file: actual, mtimeMs });
      }
    }
    if (livePids === 0) return { kind: 'not_running' };
    return { kind: 'running', rollouts: [...rollouts.values()] };
  };
}
