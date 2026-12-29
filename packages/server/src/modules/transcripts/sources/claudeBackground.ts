// What goes on in a Claude Code conversation by its record: whether a turn is under way, and what was started in the
// background and is not said to have ended, matched by the IDs the record gives. Read from the raw lines: most of what
// tells either is not a line the chat shows.
import fs from 'fs';
import type { BackgroundTasks } from './TranscriptSource';

const CHUNK_BYTES = 1024 * 1024;
/** What Claude Code answers the call that started something in the background with (`Workflow launched in background. …`). */
const LAUNCH_ANSWER = /^(Command running in background|Async agent launched|[^\n]{0,40}launched in background)/;
const STOPPING_TOOLS = new Set(['TaskStop', 'KillShell', 'KillBash']);
const NOTIFICATION = /^<task-notification>[\s\S]*<\/task-notification>\s*$/;
/** How a turn can end by itself; any other reply (a tool call, a line without a reason) is in the middle of one. */
const TURN_ENDS = new Set(['end_turn', 'stop_sequence', 'max_tokens', 'refusal', 'model_context_window_exceeded']);
const INTERRUPTED = /^\[Request interrupted by user/;
/** What a command of the CLI or of the shell (`! ls`) printed: nothing answers it. */
const COMMAND_OUTPUT = /^<(local-command|bash)-(stdout|stderr)>/;
/** A slash command as it was typed: it waits for nothing by itself. */
const COMMAND_TYPED = /^<command-(name|message|args)>/;
/** The first Claude Code that writes how a finished reply ended; an older one leaves `stop_reason` null. */
const WRITES_STOP_REASON = [2, 1, 70];

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? value as Fields : {});
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function* linesOf(file: string): Generator<string> {
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(CHUNK_BYTES);
    let held: Buffer[] = [];
    for (let read = fs.readSync(fd, chunk); read > 0; read = fs.readSync(fd, chunk)) {
      let from = 0;
      for (let at = chunk.indexOf(10); at !== -1 && at < read; at = chunk.indexOf(10, from)) {
        yield Buffer.concat([...held, chunk.subarray(from, at)]).toString('utf8');
        held = [];
        from = at + 1;
      }
      if (from < read) held.push(Buffer.from(chunk.subarray(from, read)));
    }
    if (held.length > 0) yield Buffer.concat(held).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** The notification of a task that has stopped: in a line of its own, attached to a turn, or waiting in the queue. */
function notificationOf(record: Fields): string | null {
  const attachment = fields(record.attachment);
  let said: unknown = null;
  if (record.type === 'user' && fields(record.origin).kind === 'task-notification') said = fields(record.message).content;
  else if (record.type === 'attachment' && attachment.type === 'queued_command' && attachment.commandMode === 'task-notification') said = attachment.prompt;
  else if (record.type === 'queue-operation') said = record.content;
  const notification = text(said);
  // One without a status is an event of something that goes on.
  return notification !== null && NOTIFICATION.test(notification) && notification.includes('<status>') ? notification.trim() : null;
}

function isOlderThan(version: string, than: number[]): boolean {
  const parts = version.split('.').map(Number);
  const at = than.findIndex((part, i) => parts[i] !== part);
  return at !== -1 && (parts[at] ?? 0) < than[at];
}

/** Whether a reply leaves its turn under way: a tool it asks for, or a line that does not say how it ended. */
function isMidReply(record: Fields): boolean {
  if (record.isApiErrorMessage === true) return false;
  const message = fields(record.message);
  const reason = text(message.stop_reason);
  if (reason !== null) return !TURN_ENDS.has(reason);
  const last = Array.isArray(message.content) ? fields(message.content.at(-1)).type : null;
  const version = text(record.version);
  return !(last === 'text' && version !== null && isOlderThan(version, WRITES_STOP_REASON));
}

const answerText = (content: unknown): string => (
  Array.isArray(content) ? content.map((block) => text(fields(block).text) ?? '').join('') : text(content) ?? ''
);

interface Call {
  name: string;
  input: Fields;
}

class Tasks {
  private readonly calls = new Map<string, Call>();
  private readonly running = new Map<string, string>();
  private readonly ended = new Set<string>();
  /** One end is written in up to four lines, some of them after its agent was asked to go on. */
  private readonly notified = new Set<string>();
  private midTurn = false;
  /** The line before was a command: what Claude Code puts in right after it is its prompt, which is answered. */
  private afterCommand = false;
  /** The ends seen waiting in the queue: their other lines are not counted again. */
  private readonly queued = new Set<string>();
  /** Every agent ever started, by its ID and its name, so that one that is asked to go on is known. */
  private readonly agents = new Map<string, { id: string; description: string }>();
  private unidentified = false;

  constructor(private readonly since: number) {}

  read(record: Fields): void {
    const at = Date.parse(text(record.timestamp) ?? '');
    // What an earlier process started or left unfinished ended with it. A line without a time is taken for this one's.
    const current = Number.isNaN(at) || at >= this.since;
    this.noteTurn(record, current);
    const notification = notificationOf(record);
    if (notification !== null) return this.notice(notification, record.operation === 'enqueue');
    const content = fields(record.message).content;
    if (record.isSidechain === true || !Array.isArray(content)) return;
    for (const block of content.map(fields)) {
      if (block.type === 'tool_use' && typeof block.id === 'string') this.calls.set(block.id, { name: String(block.name), input: fields(block.input) });
      if (block.type === 'tool_result' && block.is_error !== true) this.answered(block, fields(record.toolUseResult), current);
    }
  }

  result(): BackgroundTasks {
    return { running: [...this.running.values()], unidentified: this.unidentified, midTurn: this.midTurn };
  }

  private noteTurn(record: Fields, current: boolean): void {
    if (record.isSidechain === true || (record.type !== 'user' && record.type !== 'assistant')) return;
    const afterCommand = this.afterCommand;
    this.afterCommand = false;
    if (record.type === 'assistant') {
      this.midTurn = current && isMidReply(record);
    } else if (record.isCompactSummary === true) {
      this.midTurn = false;
    } else if (record.isMeta === true) {
      // What Claude Code put in by itself is not a message it is to answer, unless it is what a command sends.
      if (afterCommand) this.midTurn = current;
    } else {
      const said = answerText(fields(record.message).content);
      this.afterCommand = COMMAND_TYPED.test(said);
      this.midTurn = current && !this.afterCommand && !INTERRUPTED.test(said) && !COMMAND_OUTPUT.test(said);
    }
  }

  /** Every end that is queued counts; its other lines, and an end written without being queued, count once. */
  private notice(notification: string, enqueued: boolean): void {
    if (enqueued) {
      this.queued.add(notification);
    } else {
      if (this.queued.has(notification) || this.notified.has(notification)) return;
      this.notified.add(notification);
    }
    const id = /<task-id>([^<]+)<\/task-id>/.exec(notification)?.[1];
    if (id !== undefined) this.end(id);
  }

  private end(id: string): void {
    this.running.delete(id);
    this.ended.add(id);
  }

  private answered(block: Fields, result: Fields, current: boolean): void {
    const call = this.calls.get(String(block.tool_use_id));
    if (call && STOPPING_TOOLS.has(call.name)) {
      const stopped = text(result.task_id) ?? text(result.shell_id);
      if (stopped !== null) this.end(stopped);
      return;
    }
    if (call?.name === 'SendMessage') {
      const agent = this.agents.get(text(call.input.to) ?? '');
      if (agent && current) this.start(agent.id, agent.description);
      return;
    }
    const description = (text(call?.input.description) ?? call?.name ?? 'a background task').slice(0, 200);
    const agentId = text(result.agentId);
    // Kept of a foreground agent too: asked to go on, it does so in the background.
    if (agentId !== null) {
      for (const key of [agentId, text(call?.input.name)]) if (key !== null) this.agents.set(key, { id: agentId, description });
    }
    const launched = result.status === 'async_launched' || result.isAsync === true;
    const monitored = call?.name === 'Monitor' ? text(result.taskId) : null;
    const id = text(result.backgroundTaskId) ?? monitored ?? (launched ? agentId ?? text(result.taskId) : null);
    if (id !== null) {
      // A short one may be told of as ended before its launch is written.
      if (current && !this.ended.has(id)) this.running.set(id, description);
      return;
    }
    // Asked for in the background and answered with its result: it has ended.
    if (result.status === 'completed') return;
    const flag = call?.input.run_in_background;
    if (current && (launched || flag === true || flag === 'true' || LAUNCH_ANSWER.test(answerText(block.content)))) this.unidentified = true;
  }

  private start(id: string, description: string): void {
    this.ended.delete(id);
    this.running.set(id, description);
  }
}

/** `since`: epoch ms from which something may still be running. */
export function claudeBackgroundTasks(file: string, since: number): BackgroundTasks {
  const tasks = new Tasks(since);
  for (const line of linesOf(file)) {
    if (line === '') continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue; // being written, or not a record
    }
    tasks.read(fields(record));
  }
  return tasks.result();
}
