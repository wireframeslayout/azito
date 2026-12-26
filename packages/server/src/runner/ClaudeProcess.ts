import { spawn, type ChildProcess } from 'child_process';
import fs from 'fs';
import { createLineReader } from '../shared/sessionRunner/ndjson';
import { notFoundOnPath, planSpawn } from './claudeCommand';

const STDERR_TAIL_BYTES = 4096;
/** How long `claude` gets to end after its input is closed before its process tree is ended. */
const END_GRACE_MS = 10_000;
/** How long its pipes are still read after it has exited: a child of its own may hold them open forever. */
const DRAIN_MS = 3000;

export interface ClaudeExit {
  code: number | null;
  signal: string | null;
  stderrTail: string;
}

export interface ClaudeHandlers {
  onLine(data: Record<string, unknown>): void;
  onExit(exit: ClaudeExit): void;
}

/** `ENOENT` says nothing of where the program was looked for; it is also what a folder that is gone gives. */
function startFailure(err: NodeJS.ErrnoException, program: string, cwd: string, env: Record<string, string>): string {
  const searchedFor = err.code === 'ENOENT' && !program.includes('/') && fs.existsSync(cwd);
  return searchedFor ? notFoundOnPath(program, env) : err.message;
}

export class ClaudeProcess {
  private readonly child: ChildProcess;
  private stderrTail = '';
  private finished = false;
  private ending = false;
  readonly startedAt = Date.now();
  /** Resolves once the exit has been reported. */
  readonly closed: Promise<void>;
  private markClosed = (): void => {};

  constructor(command: string[], args: string[], cwd: string, env: Record<string, string>, handlers: ClaudeHandlers) {
    this.closed = new Promise((resolve) => { this.markClosed = resolve; });
    const plan = planSpawn(process.platform, command, args, env);
    this.child = spawn(plan.file, plan.args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
      // Its own process group, so that the whole tree can be ended.
      detached: process.platform !== 'win32',
    });
    this.child.stdout!.on('data', createLineReader(handlers.onLine, (line) => handlers.onLine({ type: 'unreadable_line', line: line.slice(0, 2000) })));
    this.child.stderr!.on('data', (chunk: Buffer) => {
      this.stderrTail = `${this.stderrTail}${chunk.toString('utf8')}`.slice(-STDERR_TAIL_BYTES);
    });
    this.child.stdin!.on('error', () => undefined); // reported to the write's own callback
    this.watchEnd(handlers, (err) => startFailure(err, command[0], cwd, env));
  }

  /** The end of the process and the end of its pipes are two things: the second is waited for only so long. */
  private watchEnd(handlers: ClaudeHandlers, describe: (err: NodeJS.ErrnoException) => string): void {
    let drain: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number | null, signal: string | null, error?: string): void => {
      if (this.finished) return;
      this.finished = true;
      clearTimeout(drain);
      this.child.stdout!.destroy();
      this.child.stderr!.destroy();
      this.killGroup(); // what it left running in its group
      handlers.onExit({ code, signal, stderrTail: error ?? this.stderrTail });
      this.markClosed();
    };
    this.child.on('error', (err) => finish(null, null, describe(err)));
    this.child.on('exit', (code, signal) => { drain = setTimeout(() => finish(code, signal), DRAIN_MS); });
    this.child.on('close', (code, signal) => finish(code, signal));
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  get alive(): boolean {
    return !this.finished && this.child.pid !== undefined && this.child.exitCode === null && this.child.signalCode === null;
  }

  /** A process that nothing has begun to end: only such a one is given anything. */
  get takesInput(): boolean {
    return this.alive && !this.ending;
  }

  /** From here on it takes nothing more, although its input is closed only later. */
  refuseInput(): void {
    this.ending = true;
  }

  /** Resolves when the line has been handed to the pipe; rejects when it could not be. */
  write(message: Record<string, unknown>): Promise<void> {
    return new Promise((resolve, reject) => {
      this.child.stdin!.write(`${JSON.stringify(message)}\n`, (err) => (err ? reject(err) : resolve()));
    });
  }

  /** Closes the input (`claude` finishes what it is doing and ends), and ends the tree if it does not. */
  end(graceMs: number = END_GRACE_MS): void {
    if (!this.alive) return;
    this.refuseInput();
    this.child.stdin!.end();
    setTimeout(() => this.killTree(), graceMs).unref();
  }

  private killTree(): void {
    const pid = this.child.pid;
    if (!this.alive || pid === undefined) return;
    if (process.platform === 'win32') {
      // Not `/T`: it follows parent IDs of processes that are gone. What claude leaves is ended by the tracker.
      spawn('taskkill', ['/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => this.child.kill());
      return;
    }
    this.killGroup();
  }

  private killGroup(): void {
    if (process.platform === 'win32' || this.child.pid === undefined) return;
    try {
      process.kill(-this.child.pid, 'SIGKILL');
    } catch {
      // No process is left in the group.
    }
  }
}
