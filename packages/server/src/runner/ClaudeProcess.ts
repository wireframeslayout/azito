import { spawn, type ChildProcess } from 'child_process';
import { createLineReader } from '../shared/sessionRunner/ndjson';
import { planSpawn } from './claudeCommand';

const STDERR_TAIL_BYTES = 4096;
/** How long `claude` gets to end after its input is closed before its process tree is ended. */
const END_GRACE_MS = 10_000;

export interface ClaudeExit {
  code: number | null;
  signal: string | null;
  stderrTail: string;
}

export interface ClaudeHandlers {
  onLine(data: Record<string, unknown>): void;
  onExit(exit: ClaudeExit): void;
}

export class ClaudeProcess {
  private readonly child: ChildProcess;
  private stderrTail = '';
  private exited = false;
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
    const finish = (code: number | null, signal: string | null, error?: string): void => {
      if (this.exited) return;
      this.exited = true;
      handlers.onExit({ code, signal, stderrTail: error ?? this.stderrTail });
      this.markClosed();
    };
    this.child.on('error', (err) => finish(null, null, err.message));
    this.child.on('close', (code, signal) => finish(code, signal));
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  get alive(): boolean {
    return !this.exited && this.child.pid !== undefined && this.child.exitCode === null && this.child.signalCode === null;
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
    this.child.stdin!.end();
    setTimeout(() => this.killTree(), graceMs).unref();
  }

  killTree(): void {
    const pid = this.child.pid;
    if (!this.alive || pid === undefined) return;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => this.child.kill());
      return;
    }
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      this.child.kill('SIGKILL');
    }
  }
}
