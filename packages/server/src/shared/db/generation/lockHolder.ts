import { spawn, type ChildProcessByStdio } from 'child_process';
import readline from 'readline';
import type { Readable, Writable } from 'stream';
import { HOLDER_SCRIPT } from './holderScript';

/** Another process has the file open (an older hub, typically), so it cannot be held. */
export class DatabaseInUseError extends Error {
  constructor(readonly file: string) {
    super(`${file} is in use by another process (an older AZITO hub?): stop it, then start again`);
    this.name = 'DatabaseInUseError';
  }
}

/** A database held so that no other process can read or write it, until `close()` or the end of this process. */
export interface HeldDatabase {
  readonly file: string;
  /** Writes a consistent copy (the WAL included) to `destination`, by SQLite's backup. */
  backup(destination: string): Promise<void>;
  close(): Promise<void>;
}

interface Answer {
  id: number;
  busy?: boolean;
  error?: string;
  files?: string[];
}

type Child = ChildProcessByStdio<Writable, Readable, null>;

/**
 * The process that holds database locks for this one (`holderScript.ts`). It ends when this process ends. If it ends while
 * it still should hold something, `onLost` is told.
 */
export class LockHolder {
  private readonly child: Child;
  private readonly waiting = new Map<number, { resolve(answer: Answer): void; reject(err: Error): void }>();
  private readonly lostHandlers: Array<() => void> = [];
  private nextId = 1;
  private stopped = false;
  private gone = false;

  constructor() {
    this.child = spawn(process.execPath, ['-e', HOLDER_SCRIPT, require.resolve('better-sqlite3')], { stdio: ['pipe', 'pipe', 'inherit'] });
    // The holder alone must not keep a finished command running: stdin closes with this process and ends it.
    this.child.unref();
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => this.answered(JSON.parse(line) as Answer));
    this.child.stdin.on('error', () => undefined); // the exit handler says what happened
    this.child.on('error', (err) => this.ended(err));
    this.child.on('exit', (code, signal) => this.ended(new Error(`The database lock holder ended (${signal ?? code})`)));
    this.idle();
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  /** Told when the process ended on its own; at once when it already has. */
  onLost(handler: () => void): void {
    if (this.died) handler();
    else this.lostHandlers.push(handler);
  }

  /** It ended without being asked to: what it held is free for anyone. */
  get died(): boolean {
    return this.gone && !this.stopped;
  }

  /** A round trip that fails unless the process is there and holds every one of `files`. */
  async verifyHeld(files: readonly string[]): Promise<void> {
    const answer = await this.ask({ command: 'held' });
    const missing = files.filter((file) => !answer.files?.includes(file));
    if (missing.length > 0) throw new Error(`The database lock holder does not hold ${missing.join(', ')}`);
  }

  /** Takes the exclusive lock of an SQLite file and keeps it; `create` makes a missing file (the run lock). */
  async hold(file: string, waitMs: number, options: { create?: boolean } = {}): Promise<HeldDatabase> {
    const answer = await this.ask({ command: 'hold', file, waitMs, create: options.create === true });
    if (answer.busy) throw new DatabaseInUseError(file);
    return {
      file,
      backup: async (destination) => { await this.ask({ command: 'backup', file, destination }); },
      close: async () => { await this.ask({ command: 'release', file }); },
    };
  }

  /** Lets go of everything and ends the holder. */
  async stop(): Promise<void> {
    if (this.gone) return;
    this.stopped = true;
    const exited = new Promise<void>((resolve) => this.child.once('exit', () => resolve()));
    this.child.ref();
    this.child.stdin.end();
    await exited;
  }

  /** The pipes keep the event loop alive only while an answer is awaited. */
  private idle(): void {
    (this.child.stdin as Writable & { unref?(): void }).unref?.();
    (this.child.stdout as Readable & { unref?(): void }).unref?.();
  }

  private busy(): void {
    (this.child.stdout as Readable & { ref?(): void }).ref?.();
    this.child.ref();
  }

  private async ask(request: Record<string, unknown>): Promise<Answer> {
    if (this.gone) throw new Error('The database lock holder is not running');
    const id = this.nextId++;
    this.busy();
    const answer = await new Promise<Answer>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ ...request, id })}\n`);
    });
    if (this.waiting.size === 0) {
      this.child.unref();
      this.idle();
    }
    if (answer.error !== undefined) throw new Error(answer.error);
    return answer;
  }

  private answered(answer: Answer): void {
    const waiter = this.waiting.get(answer.id);
    this.waiting.delete(answer.id);
    waiter?.resolve(answer);
  }

  private ended(err: Error): void {
    if (this.gone) return;
    this.gone = true;
    for (const waiter of this.waiting.values()) waiter.reject(err);
    this.waiting.clear();
    if (!this.stopped) for (const handler of this.lostHandlers) handler();
  }
}
