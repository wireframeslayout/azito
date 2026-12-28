// What a Claude Code started in the background and its record does not say has ended, matched by the IDs the record gives.
// Read from the raw lines: most of what tells an end is not a line the chat shows.
import fs from 'fs';
import type { BackgroundTasks } from './TranscriptSource';

const CHUNK_BYTES = 1024 * 1024;
/** What Claude Code answers the call that started something in the background with. */
const LAUNCH_ANSWER = /^(Command running in background|Async agent launched)/;
const STOPPING_TOOLS = new Set(['TaskStop', 'KillShell', 'KillBash']);
const NOTIFICATION = /^<task-notification>[\s\S]*<\/task-notification>\s*$/;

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

/** The task a notification says has stopped: in a line of its own, attached to a turn, or waiting in the queue. */
function notifiedTask(record: Fields): string | null {
  const attachment = fields(record.attachment);
  let said: unknown = null;
  if (record.type === 'user' && fields(record.origin).kind === 'task-notification') said = fields(record.message).content;
  else if (record.type === 'attachment' && attachment.type === 'queued_command' && attachment.commandMode === 'task-notification') said = attachment.prompt;
  else if (record.type === 'queue-operation') said = record.content;
  const notification = text(said);
  // One without a status is an event of something that goes on.
  if (notification === null || !NOTIFICATION.test(notification) || !notification.includes('<status>')) return null;
  return /<task-id>([^<]+)<\/task-id>/.exec(notification)?.[1] ?? null;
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
  /** Every agent ever started, by its ID and its name, so that one that is asked to go on is known. */
  private readonly agents = new Map<string, { id: string; description: string }>();
  private unidentified = false;

  constructor(private readonly since: number) {}

  read(record: Fields): void {
    const notified = notifiedTask(record);
    if (notified !== null) return this.end(notified);
    const content = fields(record.message).content;
    if (record.isSidechain === true || !Array.isArray(content)) return;
    const at = Date.parse(text(record.timestamp) ?? '');
    for (const block of content.map(fields)) {
      if (block.type === 'tool_use' && typeof block.id === 'string') this.calls.set(block.id, { name: String(block.name), input: fields(block.input) });
      if (block.type === 'tool_result' && block.is_error !== true) this.answered(block, fields(record.toolUseResult), at);
    }
  }

  result(): BackgroundTasks {
    return { running: [...this.running.values()], unidentified: this.unidentified };
  }

  private end(id: string): void {
    this.running.delete(id);
    this.ended.add(id);
  }

  private answered(block: Fields, result: Fields, at: number): void {
    const call = this.calls.get(String(block.tool_use_id));
    // What an earlier process started ended with it. A line without a time is taken for this one's.
    const current = Number.isNaN(at) || at >= this.since;
    if (call && STOPPING_TOOLS.has(call.name)) {
      const stopped = text(result.task_id) ?? text(result.shell_id);
      if (stopped !== null) this.end(stopped);
      return;
    }
    if (call?.name === 'SendMessage') {
      const agent = this.agents.get(text(call.input.to) ?? '');
      if (agent && current) this.running.set(agent.id, agent.description);
      return;
    }
    const agentId = result.isAsync === true ? text(result.agentId) : null;
    const id = text(result.backgroundTaskId) ?? agentId;
    const description = (text(call?.input.description) ?? call?.name ?? 'a background task').slice(0, 200);
    if (id === null) {
      const flag = call?.input.run_in_background;
      if (current && (flag === true || flag === 'true' || LAUNCH_ANSWER.test(answerText(block.content)))) this.unidentified = true;
      return;
    }
    if (agentId !== null) {
      for (const key of [agentId, text(call?.input.name)]) if (key !== null) this.agents.set(key, { id: agentId, description });
    }
    // A short one may be told of as ended before its launch is written.
    if (current && !this.ended.has(id)) this.running.set(id, description);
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
