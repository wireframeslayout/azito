// The terminal side of a test: the real `SessionTerminal` over a mux whose windows are real shells, and a stand-in for the
// interactive `claude` whose path says it is Claude Code (so that the process is told apart as a real one is).
import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import { chatWorkspaceName } from '../../../shared/resourceNames';
import { KeyedMutex } from '../../../shared/keyedMutex';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { resolveCurrentHostEnv } from '../../../shared/os/hostEnv';
import { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import { TransportFactory } from '../../servers/transport/TransportFactory';
import { TaskTempFiles } from '../../../shared/os/taskTempFiles';
import type { MuxDriverRegistry } from '../../tmux/MuxDriverRegistry';
import type { MuxRef } from '@azito/shared';
import { agentTmuxExists } from '../../tmux/testing/agentTmuxExists';
import { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { claudeFolders } from '../claudeFolder';
import type { CliToolsFor } from '../terminal/cliTools';
import type { StopGate } from '../stopGate';
import type { PaneProgram } from '../../tmux/IMuxClient';
import { SessionTerminal } from '../terminal/SessionTerminal';
import { isAlive, type Fixture } from './sessionHarness';

const CLI = `
const fs = require('fs');
fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + '\\n');
setInterval(() => {}, 1000);
`;

/** The same machine, taken for a Windows host where how a CLI is started is decided. */
function windowsHosts(factory: TransportFactory): TransportFactory {
  return Object.assign(Object.create(factory) as TransportFactory, { hostProfileFor: () => ({ platform: 'win32' as const, arch: 'x64' as const }) });
}

/** Claude Code waiting for a message: an empty input between its two rules. */
export const IDLE_SCREEN = ['──────────────────────', '> ', '──────────────────────', '  ? for shortcuts'].join('\n');

export interface CliStart {
  pid: number;
  argv: string[];
  cwd: string;
  /** The `CLAUDE_CONFIG_DIR` it was started with; null when none was set. */
  configDir: string | null;
}

export class FakeTerminal {
  private readonly shells = new Map<string, ChildProcess>();
  private readonly log: string;
  private readonly script: string;
  private readonly configFile: string;
  /** Replaced by a test that looks at the keys. */
  cliTools: CliToolsFor = () => ({ configFile: this.configFile, allowedTools: ['mcp__azito__wiki_search'], env: {} });
  /** What the windows' shells have in their environment besides the test's own. */
  shellEnv: Record<string, string> = {};
  /** What every pane shows. */
  screen = IDLE_SCREEN;
  /** Set to make closing a window fail, leaving it there. */
  failClosing = false;
  /** Run just before a window is closed. */
  beforeClose: (() => void) | null = null;
  /** Set to have the mux say that no window is there, although the shells live on. */
  hidden = false;
  /** Set to have tmux not answer: whether a window is there cannot be told. */
  unanswering = false;
  /** Run just before a command is typed. */
  beforeTyping: (() => void) | null = null;
  /** Set before the hub is built to have the CLI started as the window's first pane, as on a Windows host. */
  asProgram = false;
  /** Set to have the next window made, and the answer of its making lost. */
  loseAnswer = false;
  /** With `asProgram`: the pane ends with the CLI, as a Windows pane does; the mux keeps it. */
  paneEndsWithCli = false;
  /** With `asProgram`: what started the CLI takes a moment to end after it (cmd.exe after a `.cmd` shim). */
  startedByLingers = false;
  /** Set to make the next command that is typed fail. */
  failTyping = false;
  /** Set to what making a window fails with, before anything is made. */
  openError: Error | null = null;

  constructor(fixture: Fixture) {
    const dir = path.join(fixture.root, 'node_modules', '@anthropic-ai', 'claude-code');
    fs.mkdirSync(dir, { recursive: true });
    this.script = path.join(dir, 'cli.js');
    fs.writeFileSync(this.script, CLI);
    this.log = path.join(fixture.root, 'cli.log');
    this.configFile = path.join(fixture.root, 'cli-mcp.json');
  }

  starts(): CliStart[] {
    if (!fs.existsSync(this.log)) return [];
    return fs.readFileSync(this.log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as CliStart);
  }

  live(): number[] {
    return this.starts().map((start) => start.pid).filter(isAlive);
  }

  /** Every line typed into a window, as it would stay on its screen. */
  readonly typed: string[] = [];

  /** What a user types into a window's shell. */
  type(window: string, line: string): void {
    this.shells.get(window)!.stdin!.write(`${line}\n`);
  }

  /** A window a user made: a shell of its own, in no workspace of the chats. */
  async openUserWindow(name: string): Promise<void> {
    await this.mux().openWindow(null, 'work', name);
  }

  /** A window made by a hub that ended before it wrote it down. */
  openUnrecorded(name: string, args: string): void {
    this.mux().openWindow(null, chatWorkspaceName, name).then(() => this.type(name, `exec ${this.command(args)}`));
  }

  windowNames(): string[] {
    return [...this.shells.keys()];
  }

  /** The command a user would type to start the stand-in CLI. */
  command(args: string): string {
    return `'${process.execPath}' '${this.script}' ${args}`;
  }

  /** `claude` started by a user in a terminal that is not one of the windows. */
  startElsewhere(args: string[]): ChildProcess {
    return spawn(process.execPath, [this.script, ...args], { stdio: 'ignore', env: { ...process.env, FAKE_CLI_LOG: this.log } });
  }

  build(db: SqliteDatabase, gate: StopGate): SessionTerminal {
    const hostEnv = resolveCurrentHostEnv();
    const serverRepo = new SqliteServerRepository(db, null);
    const transportFactory = new TransportFactory('http://localhost:0', hostEnv, TaskTempFiles.fromHostEnv(hostEnv), null as never);
    return new SessionTerminal({
      windowRepo: new SqliteWindowRepository(db),
      muxDriverRegistry: { resolve: () => this.mux() } as unknown as MuxDriverRegistry,
      serverRepo,
      serverIsolationMutex: new KeyedMutex(),
      transportFactory: this.asProgram ? windowsHosts(transportFactory) : transportFactory,
      uiTokenEnv: () => ({}),
      claudeCommand: [process.execPath, this.script],
      claudeFolder: claudeFolders(transportFactory, null),
      // Never the file of whoever runs the tests.
      trustFolder: async () => ({ action: 'skipped', reason: 'a test' }),
      cliTools: (session) => this.cliTools(session),
      warn: () => {},
      windowsChanged: () => {},
    }, gate);
  }

  /** Ends what is left; the windows belong to the test. */
  destroy(): void {
    for (const name of [...this.shells.keys()]) this.close(name);
    for (const pid of this.live()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (err) {
        // The kill of its window's group may have reached it only now.
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
      }
    }
  }

  private close(name: string): void {
    const shell = this.shells.get(name);
    if (!shell) return;
    this.shells.delete(name);
    try {
      process.kill(-shell.pid!, 'SIGKILL');
    } catch {
      // Everything in it has ended.
    }
  }

  private readonly exists = agentTmuxExists((window) => {
    if (this.unanswering) return 'command timed out';
    return !this.hidden && this.shells.has(window) ? null : `can't find window: ${window}`;
  });

  private mux() {
    const ok = { code: 0, stdout: '', stderr: '' };
    const open = (workspace: string, window: string) => {
      if (this.openError) throw this.openError;
      // Its own process group, like a pane: closing the window ends what runs in it.
      this.shells.set(window, spawn('sh', [], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, ...this.shellEnv, FAKE_CLI_LOG: this.log } }));
      return { ref: { kind: 'tmux' as const, workspace, window }, result: ok, windowName: window };
    };
    const made = (workspace: string, window: string, program?: PaneProgram) => {
      const created = open(workspace, window);
      if (program) {
        const env = Object.entries(program.env ?? {}).map(([key, value]) => `${key}='${value}' `).join('');
        const exec = this.paneEndsWithCli ? 'exec ' : '';
        const after = this.startedByLingers ? '; sleep 2' : '';
        this.type(window, `cd '${program.cwd}' && ${env}${exec}${program.argv.map((word) => `'${word}'`).join(' ')}${after}`);
      }
      if (this.loseAnswer) {
        this.loseAnswer = false;
        throw new Error('the connection was lost');
      }
      return created;
    };
    return {
      listWorkspacesStrict: async () => (this.unanswering ? Promise.reject(new Error('tmux did not answer')) : !this.hidden && this.shells.size > 0 ? [{ name: chatWorkspaceName, windows: [...this.shells.keys()].map((name) => ({ name })) }] : []),
      panePidByHandle: async (_s: unknown, name: string) => this.shells.get(name)?.pid ?? null,
      openWorkspace: async (_s: unknown, name: string, opts: { windowName: string; program?: PaneProgram }) => made(name, opts.windowName, opts.program),
      openWindow: async (_s: unknown, workspace: string, base: string, opts?: { program?: PaneProgram }) => made(workspace, base, opts?.program),
      resolvePane: async (_s: unknown, ref: { window: string }) => ref.window,
      sendKeysToHandle: async (_s: unknown, name: string, keys: string[]) => {
        if (this.failTyping) throw new Error('the pane is gone');
        this.beforeTyping?.();
        this.typed.push(keys[0]);
        this.shells.get(name)!.stdin!.write(`${keys[0]}\n`);
      },
      // Through the real tmux client, over a transport that answers a failed command as an agent does.
      windowExists: (_s: unknown, ref: MuxRef) => this.exists(ref),
      probePane: async (_s: unknown, target: string) => {
        if (this.unanswering) return { alive: false, verified: false };
        const shell = this.shells.get(target.split(':').at(-1)!);
        return { alive: !this.hidden && !!shell && shell.exitCode === null && shell.signalCode === null, verified: true };
      },
      paneCommandByHandle: async () => 'sh',
      captureScreen: async () => ({ code: 0, stdout: this.screen, stderr: '' }),
      listPanesByRef: async (_s: unknown, ref: { window: string }) => [{ ordinal: 1, handle: ref.window, title: '', command: 'sh', active: true }],
      closeWindow: async (_s: unknown, ref: { window: string }) => {
        this.beforeClose?.();
        if (this.failClosing) throw new Error('the mux does not answer');
        this.close(ref.window);
        return ok;
      },
    };
  }
}
