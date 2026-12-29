// A harness for the tests only (it is in no bundle): a process per message, no questions, no schedules, no title, no
// permission mode. It shows that the common side fits a harness that is not one process that keeps running.
import { spawn, type ChildProcess } from 'child_process';
import { createLineReader } from '../../shared/sessionRunner/ndjson';
import { keptFields, type HarnessEvent, type HarnessReader } from '../../shared/sessionRunner/harness/HarnessEvents';
import type { RunnerCommand, RunnerSpec } from '../../shared/sessionRunner/protocol';
import type { HarnessDefinition, HarnessDriver, HarnessHandlers } from '../harness/HarnessDriver';

export const PER_TURN_HARNESS = 'per-turn';

function events(data: Record<string, unknown>): HarnessEvent[] {
  if (data.t === 'partial') {
    return [{ kind: 'partial', data: { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: data.text } } } }];
  }
  const ids = [String(data.id)];
  if (data.t === 'began') return [{ kind: 'commands', ids, started: true, end: null, released: false }];
  if (data.t !== 'done') return [];
  const end = data.interrupted ? 'interrupted' : data.ok ? 'completed' : 'failed';
  return [
    { kind: 'turn_ended', end, reason: null, reply: typeof data.reply === 'string' ? data.reply : '' },
    { kind: 'commands', ids, started: false, end, released: true },
  ];
}

export const perTurnReader: HarnessReader = {
  events,
  isEssential: (data) => data.t === 'began' || data.t === 'done',
  shortened: (data) => keptFields(data, ['t', 'id', 'ok', 'interrupted']),
};

interface Turn {
  id: string;
  child: ChildProcess;
  /** Its end has been said: it is said once, whatever comes first. */
  ended: boolean;
}

class PerTurnDriver implements HarnessDriver {
  private turn: Turn | null = null;
  /** Messages that came while a turn was going: one process at a time. */
  private readonly waiting: { id: string; text: string }[] = [];
  private ending = false;
  private reported = false;
  readonly closed: Promise<void>;
  private markClosed = (): void => {};

  constructor(private readonly spec: RunnerSpec, private readonly env: Record<string, string>, private readonly handlers: HarnessHandlers) {
    this.closed = new Promise((resolve) => { this.markClosed = resolve; });
  }

  get takesInput(): boolean {
    return !this.ending && !this.reported;
  }

  /** Also between turns, with no process: the conversation has not ended. */
  get alive(): boolean {
    return !this.reported;
  }

  deliver(command: RunnerCommand): Promise<void> {
    if (command.kind === 'user') {
      if (!this.turn || this.turn.ended) return this.start(command.id, command.text);
      this.waiting.push({ id: command.id, text: command.text });
      return Promise.resolve();
    }
    if (command.kind !== 'interrupt') return Promise.reject(new Error(`This harness has no ${command.kind}`));
    this.interrupt(command.target);
    return Promise.resolve();
  }

  private interrupt(target: string): void {
    const line = { t: 'done', id: target, ok: false, interrupted: true };
    const at = this.waiting.findIndex((message) => message.id === target);
    if (at >= 0) {
      this.waiting.splice(at, 1);
      this.handlers.onLine(line);
    } else if (this.turn?.id === target) {
      const { turn } = this;
      this.endTurn(turn, line);
      turn.child.kill('SIGKILL');
    }
  }

  refuseInput(): void {
    this.ending = true;
  }

  end(): void {
    this.ending = true;
    const child = this.turn?.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.once('close', () => this.report());
      child.kill('SIGKILL');
    } else {
      queueMicrotask(() => this.report());
    }
  }

  private start(id: string, text: string): Promise<void> {
    const [program, ...leading] = this.spec.command;
    const child = spawn(program, leading, { cwd: this.spec.cwd, env: this.env, stdio: ['pipe', 'pipe', 'ignore'] });
    const turn: Turn = { id, child, ended: false };
    this.turn = turn;
    this.handlers.onProcess({ pid: child.pid ?? null, startedAt: Date.now() });
    child.on('error', () => undefined); // the write below fails then
    child.stdout!.on('data', createLineReader((data) => {
      if (data.t === 'done') this.endTurn(turn, data);
      else this.handlers.onLine(data);
    }, () => undefined));
    // `close`, not `exit`: the process may be gone before the last of its output is read.
    child.on('close', () => {
      if (!this.ending) this.endTurn(turn, { t: 'done', id, ok: false });
    });
    return new Promise((resolve, reject) => {
      child.stdin!.on('error', () => undefined);
      child.stdin!.write(`${JSON.stringify({ id, text })}\n`, (err) => (err ? reject(err) : resolve()));
    });
  }

  private endTurn(turn: Turn, line: Record<string, unknown>): void {
    if (turn.ended) return;
    turn.ended = true;
    this.handlers.onLine(line);
    const next = this.ending ? undefined : this.waiting.shift();
    // Already taken: one that cannot be written is ended by its process closing.
    if (next) void this.start(next.id, next.text).catch(() => undefined);
  }

  private report(): void {
    if (this.reported) return;
    this.reported = true;
    this.handlers.onExit({ code: 0, signal: null, stderrTail: '' });
    this.markClosed();
  }
}

export const perTurnDefinition: HarnessDefinition = {
  name: PER_TURN_HARNESS,
  reader: perTurnReader,
  start: (spec, env, handlers) => new PerTurnDriver(spec, env, handlers),
};
