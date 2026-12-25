import { controlResponseLine, denyResponse, readClaudeEvent, requestIdOf } from '../shared/sessionRunner/records';
import type { OutputRecord, ReceiptOutcome, RunnerCommand } from '../shared/sessionRunner/protocol';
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
}

/** What one `claude` is doing: which messages are not finished, which requests wait for an answer. */
export class Conversation {
  private readonly openCommands = new Set<string>();
  private readonly openRequests = new Map<string, Record<string, unknown>>();
  private readonly inFlight = new Map<string, Promise<Receipt>>();
  private claude: ClaudeProcess | null = null;
  private listener: ConversationListener | null = null;
  /** No hub for too long: requests are refused and the runner ends when the current message does. */
  private draining = false;
  lastActivity = Date.now();

  constructor(
    private readonly ledger: CommandLedger,
    private readonly output: OutputLog,
    private readonly steps: CommandSteps = {},
  ) {}

  attach(claude: ClaudeProcess): void {
    this.claude = claude;
  }

  listen(listener: ConversationListener | null): void {
    this.listener = listener;
  }

  get busy(): boolean {
    return this.openCommands.size > 0 || this.openRequests.size > 0 || this.inFlight.size > 0;
  }

  get requests(): Record<string, unknown>[] {
    return [...this.openRequests.values()];
  }

  onLine(data: Record<string, unknown>): void {
    this.lastActivity = Date.now();
    // Text in progress is only for a hub that is watching: the transcript holds the whole message.
    if (data.type === 'stream_event') {
      this.listener?.partial(data);
      return;
    }
    const event = readClaudeEvent(data);
    if (event.end) for (const id of event.commandIds) this.openCommands.delete(id);
    const requestId = requestIdOf(data);
    if (requestId) this.openRequests.set(requestId, data);
    if (data.type === 'control_cancel_request' && typeof data.request_id === 'string') this.openRequests.delete(data.request_id);
    this.emit('claude', data);
    if (requestId && this.draining) void this.respond(requestId, denyResponse(NO_HUB_MESSAGE));
  }

  onExit(exit: ClaudeExit): void {
    this.openCommands.clear();
    this.openRequests.clear();
    this.emit('runner', { type: 'claude_exit', ...exit });
  }

  /** Takes a command once: the same ID is answered again, never written again. */
  take(command: RunnerCommand): Promise<Receipt> {
    const running = this.inFlight.get(command.id);
    if (running) return running;
    const phase = this.ledger.phase(command.id);
    if (phase === 'delivered') return Promise.resolve({ outcome: 'delivered' });
    if (phase === 'accepted') return Promise.resolve({ outcome: 'unknown', reason: 'the runner ended while it was delivering this' });
    if (!this.claude?.alive) return Promise.resolve({ outcome: 'rejected', reason: 'claude has ended' });
    const delivery = this.deliver(command, this.claude).finally(() => this.inFlight.delete(command.id));
    this.inFlight.set(command.id, delivery);
    return delivery;
  }

  async respond(requestId: string, response: Record<string, unknown>): Promise<void> {
    const request = this.openRequests.get(requestId);
    if (!request || !this.claude?.alive) return;
    this.openRequests.delete(requestId);
    this.lastActivity = Date.now();
    await this.claude.write(controlResponseLine(request, response)).catch((err: unknown) => {
      this.emit('runner', { type: 'response_failed', request_id: requestId, error: String(err) });
    });
  }

  drain(on: boolean): void {
    this.draining = on;
    if (on) for (const id of [...this.openRequests.keys()]) void this.respond(id, denyResponse(NO_HUB_MESSAGE));
  }

  private async deliver(command: RunnerCommand, claude: ClaudeProcess): Promise<Receipt> {
    this.steps.beforeAccept?.();
    this.ledger.record(command.id, 'accepted');
    this.steps.accepted?.();
    this.lastActivity = Date.now();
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

  private emit(source: OutputRecord['source'], data: Record<string, unknown>): void {
    const record = this.output.append(source, data);
    this.listener?.record(record);
  }
}

function claudeLine(command: RunnerCommand): Record<string, unknown> {
  if (command.kind === 'interrupt') return { type: 'control_request', request_id: command.id, request: { subtype: 'interrupt' } };
  return { type: 'user', uuid: command.id, message: { role: 'user', content: [{ type: 'text', text: command.text }] } };
}
