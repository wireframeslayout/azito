import { randomUUID } from 'crypto';
import { backgroundTasksOf, controlErrorLine, controlResponseLine, denyResponse, isTitleAnswer, isToolRequest, readClaudeEvent, requestIdOf, wakeupSourceOf, type ClaudeEvent } from '../shared/sessionRunner/records';
import { hasSchedules, type OutputRecord, type ReceiptOutcome, type RunnerCommand, type RunnerWork } from '../shared/sessionRunner/protocol';
import type { ScheduleState, ScheduleTracker } from '../shared/sessionRunner/scheduleTracker';
import type { CommandLedger } from './CommandLedger';
import type { OutputLog } from './OutputLog';
import type { ClaudeExit, ClaudeProcess } from './ClaudeProcess';

export const NO_HUB_MESSAGE = 'AZITO is not there to answer this, so it was refused. Do not retry; end your turn and say what you needed.';

export interface Receipt {
  outcome: ReceiptOutcome;
  reason?: string;
}

/** Points where the fault tests end the runner. */
export interface CommandSteps {
  beforeAccept?(): void;
  accepted?(): void;
  written?(): void;
  delivered?(): void;
}

export interface ConversationListener {
  record(record: OutputRecord): void;
  partial(data: Record<string, unknown>): void;
  work(work: RunnerWork): void;
}

/** What one `claude` is doing: unfinished messages, unanswered requests, turns of its own, background tasks and schedules. */
export class Conversation {
  private readonly openCommands = new Set<string>();
  /** The messages the turn being worked on has taken. None during a turn of its own. */
  private readonly started = new Set<string>();
  private selfTurn: string | null = null;
  /** The ID `claude` announced the turn of a schedule under: its end ends that turn, also without a `result`. */
  private scheduledTurn: string | null = null;
  private background: RunnerWork['background'] = [];
  private readonly openRequests = new Map<string, Record<string, unknown>>();
  /** Changes of the permission mode `claude` has not answered yet: request ID to what is told why not (null: done). */
  private readonly modeChanges = new Map<string, (refused: string | null) => void>();
  /** Requests whose answer is being written now. */
  private readonly responding = new Set<string>();
  private readonly inFlight = new Map<string, Promise<Receipt>>();
  private claude: ClaudeProcess | null = null;
  private listener: ConversationListener | null = null;
  /** No hub for too long: requests are refused and the runner ends when the current message does. */
  private draining = false;
  /** By `performance.now()`: how long it is quiet does not change with a corrected clock. */
  lastActivity = performance.now();

  constructor(
    private readonly ledger: CommandLedger,
    private readonly output: OutputLog,
    private readonly schedules: ScheduleTracker,
    private readonly saveSchedules: (state: ScheduleState) => void,
    private readonly steps: CommandSteps = {},
  ) {}

  attach(claude: ClaudeProcess): void {
    this.claude = claude;
  }

  listen(listener: ConversationListener | null): void {
    this.listener = listener;
  }

  /** In a turn: a message, a request or a turn of its own. */
  get working(): boolean {
    return this.selfTurn !== null || this.openCommands.size > 0 || this.openRequests.size > 0 || this.inFlight.size > 0;
  }

  /** Anything that ending `claude` would cut off. */
  get busy(): boolean {
    return this.working || this.background.length > 0;
  }

  get work(): RunnerWork {
    const { schedules, unknown } = this.schedules.state;
    return { selfTurn: this.selfTurn, background: this.background, schedules, schedulesUnknown: unknown };
  }

  get hasSchedules(): boolean {
    return hasSchedules(this.work);
  }

  /**
   * What keeps it from ending by itself when it is in no turn. A list of schedules that is not known counts for
   * `unknownMs` after the last thing that happened. `now`: by `performance.now()`.
   */
  hasWork(now: number, unknownMs: number): boolean {
    const { schedules, unknown, unconfirmed } = this.schedules.state;
    return this.background.length > 0 || schedules.some((schedule) => !unconfirmed.includes(schedule.id))
      || (unknown && now - this.lastActivity < unknownMs);
  }

  /** Time has passed. `now`: epoch ms. */
  expireSchedules(now: number): void {
    const before = JSON.stringify(this.work);
    this.changeSchedules(() => this.schedules.expire(now));
    if (JSON.stringify(this.work) !== before) this.listener?.work(this.work);
  }

  get requests(): Record<string, unknown>[] {
    return [...this.openRequests.values()];
  }

  onLine(data: Record<string, unknown>): void {
    // The answer to a title request is no work: it must not keep an idle runner alive.
    if (!isTitleAnswer(data)) this.lastActivity = performance.now();
    // Text in progress is only for a hub that is watching: the transcript holds the whole message.
    if (data.type === 'stream_event') {
      this.listener?.partial(data);
      return;
    }
    const before = JSON.stringify(this.work);
    this.changeSchedules(() => this.schedules.read(data, Date.now()));
    this.takeModeAnswer(data);
    this.track(data, readClaudeEvent(data));
    const requestId = requestIdOf(data);
    if (requestId && !isToolRequest(data)) return void this.claude?.write(controlErrorLine(requestId)).catch(() => undefined);
    if (requestId) this.openRequests.set(requestId, data);
    if (data.type === 'control_cancel_request' && typeof data.request_id === 'string') this.openRequests.delete(data.request_id);
    this.emit('claude', data);
    if (JSON.stringify(this.work) !== before) this.listener?.work(this.work);
    if (requestId && this.draining) void this.refuse(requestId);
  }

  /** Asks `claude` to name the conversation from `text`. Best effort: it is not work, and writing is not waited for. */
  title(requestId: string, text: string): void {
    if (!this.claude?.takesInput) return;
    void this.claude.write(titleRequestLine(requestId, text)).catch(() => undefined);
  }

  /**
   * Asks `claude` to follow another permission mode; resolves when it has answered, with why not, or null. A late answer
   * still resolves it: what `claude` did is what counts.
   */
  setPermissionMode(id: string, mode: string): Promise<string | null> {
    const claude = this.claude;
    if (!claude?.takesInput) return Promise.resolve('claude has ended');
    const requestId = `mode:${id}`;
    this.lastActivity = performance.now();
    return new Promise((resolve) => {
      this.modeChanges.set(requestId, resolve);
      claude.write({ type: 'control_request', request_id: requestId, request: { subtype: 'set_permission_mode', mode } })
        .catch((err: unknown) => this.endModeChange(requestId, String(err)));
    });
  }

  /** Records something the runner saw, for the hub. */
  note(data: Record<string, unknown>): void {
    this.emit('runner', data);
  }

  /** `instance`: which start of the runner saw it, written with the end. */
  onExit(exit: ClaudeExit & { instance?: number }): void {
    const cut = this.background.map((task) => task.description);
    const inOwnTurn = this.selfTurn !== null;
    this.openCommands.clear();
    this.openRequests.clear();
    this.started.clear();
    this.selfTurn = null;
    this.background = [];
    // Not saved: a later runner reads what was scheduled when it ended.
    this.schedules.clear();
    for (const requestId of [...this.modeChanges.keys()]) this.endModeChange(requestId, 'claude has ended');
    this.emit('runner', { type: 'claude_exit', ...exit, ...(cut.length > 0 ? { background: cut } : {}), ...(inOwnTurn ? { selfTurn: true } : {}) });
    this.listener?.work(this.work);
  }

  /** Takes a command once: the same ID is answered again, never written again. */
  take(command: RunnerCommand): Promise<Receipt> {
    const running = this.inFlight.get(command.id);
    if (running) return running;
    const phase = this.ledger.phase(command.id);
    if (phase === 'delivered') return Promise.resolve({ outcome: 'delivered' });
    if (phase === 'accepted') return Promise.resolve({ outcome: 'unknown', reason: 'the runner ended while it was delivering this' });
    // One being ended is still a process: a message written to it then could not be told as delivered or not.
    if (!this.claude?.takesInput) return Promise.resolve({ outcome: 'rejected', reason: 'claude has ended' });
    // An interrupt that arrives late must not stop something else.
    if (command.kind === 'interrupt' && !this.isRunning(command.target)) return Promise.resolve({ outcome: 'rejected', reason: 'target_finished' });
    const delivery = this.deliver(command, this.claude).finally(() => this.inFlight.delete(command.id));
    this.inFlight.set(command.id, delivery);
    return delivery;
  }

  /**
   * Gives claude the answer to a request, once: the ID is written down first, and the hub is told with a record when claude
   * has it (again when asked again), or that the request is not waiting any more.
   */
  async respond(requestId: string, response: Record<string, unknown>): Promise<void> {
    if (this.responding.has(requestId)) return;
    const key = `response:${requestId}`;
    const phase = this.ledger.phase(key);
    if (phase === 'delivered') return this.emit('runner', { type: 'request_answered', request_id: requestId });
    if (!this.openRequests.has(requestId) || !this.claude?.alive) {
      return this.emit('runner', { type: 'request_gone', request_id: requestId, reason: phase === 'accepted' ? 'delivery_unknown' : 'not_waiting' });
    }
    this.openRequests.delete(requestId);
    this.responding.add(requestId);
    this.lastActivity = performance.now();
    try {
      this.ledger.record(key, 'accepted');
      await this.claude.write(controlResponseLine(requestId, response));
      this.ledger.record(key, 'delivered');
      this.emit('runner', { type: 'request_answered', request_id: requestId });
    } catch {
      this.emit('runner', { type: 'request_gone', request_id: requestId, reason: 'delivery_unknown' });
    } finally {
      this.responding.delete(requestId);
    }
  }

  drain(on: boolean): void {
    this.draining = on;
    if (on) for (const id of [...this.openRequests.keys()]) void this.refuse(id);
  }

  /** No hub is there to ask: claude is told so, and the hub learns why the request ended when it is back. */
  private async refuse(requestId: string): Promise<void> {
    if (!this.openRequests.delete(requestId) || !this.claude?.alive) return;
    this.emit('runner', { type: 'request_gone', request_id: requestId, reason: 'no_hub' });
    await this.claude.write(controlResponseLine(requestId, denyResponse(NO_HUB_MESSAGE))).catch(() => undefined);
  }

  private async deliver(command: RunnerCommand, claude: ClaudeProcess): Promise<Receipt> {
    this.steps.beforeAccept?.();
    this.ledger.record(command.id, 'accepted');
    this.steps.accepted?.();
    this.lastActivity = performance.now();
    if (command.kind === 'user') this.openCommands.add(command.id);
    try {
      await claude.write(claudeLine(command));
    } catch (err) {
      this.openCommands.delete(command.id);
      // A failed write means claude is ending: its exit (with what it said) is reported before this receipt.
      await claude.closed;
      return { outcome: 'unknown', reason: String(err) };
    }
    this.steps.written?.();
    this.ledger.record(command.id, 'delivered');
    this.steps.delivered?.();
    return { outcome: 'delivered' };
  }

  private isRunning(target: string): boolean {
    return target === this.selfTurn || this.openCommands.has(target);
  }

  private track(data: Record<string, unknown>, event: ClaudeEvent): void {
    // The turn of a schedule is announced under an ID of its own: no message of ours.
    const scheduled = wakeupSourceOf(data) !== null;
    for (const id of event.commandIds) {
      if (event.started && !scheduled) this.started.add(id);
      if (!event.end) continue;
      if (id === this.scheduledTurn) this.selfTurn = this.scheduledTurn = null;
      this.openCommands.delete(id);
      if (data.type === 'command_lifecycle') this.started.delete(id);
    }
    // A turn that begins with no message of ours is one the agent started by itself.
    if ((scheduled || (data.type === 'system' && data.subtype === 'init')) && this.started.size === 0) {
      this.selfTurn ??= `self-${randomUUID()}`;
      if (scheduled) this.scheduledTurn = event.commandIds[0] ?? null;
      this.changeSchedules(() => this.schedules.selfTurnStarted(Date.now()));
    }
    if (data.type === 'result') this.selfTurn = null;
    this.background = backgroundTasksOf(data) ?? this.background;
  }

  private takeModeAnswer(data: Record<string, unknown>): void {
    if (data.type !== 'control_response') return;
    const answer = data.response as { subtype?: unknown; request_id?: unknown; error?: unknown } | null | undefined;
    if (typeof answer?.request_id !== 'string') return;
    this.endModeChange(answer.request_id, answer.subtype === 'success' ? null : String(answer.error ?? 'refused'));
  }

  private endModeChange(requestId: string, refused: string | null): void {
    this.modeChanges.get(requestId)?.(refused);
    this.modeChanges.delete(requestId);
  }

  private changeSchedules(change: () => void): void {
    const before = JSON.stringify(this.schedules.state);
    change();
    if (JSON.stringify(this.schedules.state) !== before) this.saveSchedules(this.schedules.state);
  }

  private emit(source: OutputRecord['source'], data: Record<string, unknown>): void {
    const record = this.output.append(source, data);
    if (record) this.listener?.record(record);
  }
}

const TITLE_DESCRIPTION_LIMIT = 2000;

function titleRequestLine(requestId: string, text: string): Record<string, unknown> {
  return {
    type: 'control_request',
    request_id: `title:${requestId}`,
    request: { subtype: 'generate_session_title', description: [...text].slice(0, TITLE_DESCRIPTION_LIMIT).join(''), persist: false },
  };
}

function claudeLine(command: RunnerCommand): Record<string, unknown> {
  if (command.kind === 'interrupt') return { type: 'control_request', request_id: command.id, request: { subtype: 'interrupt' } };
  if (command.kind === 'stop_task') {
    return { type: 'control_request', request_id: command.id, request: { subtype: 'stop_task', task_id: command.taskId } };
  }
  return { type: 'user', uuid: command.id, message: { role: 'user', content: [{ type: 'text', text: command.text }] } };
}
