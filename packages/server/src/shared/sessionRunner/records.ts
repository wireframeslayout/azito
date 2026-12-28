// What the lines of `claude -p --output-format stream-json` say about a message's progress. The runner reads them to know
// whether it is busy; the hub to record turns. Unknown kinds are kept and ignored.

export type CommandEnd = 'completed' | 'interrupted' | 'failed';

export interface ClaudeEvent {
  /** IDs of the user messages the line is about. */
  commandIds: string[];
  started: boolean;
  end: CommandEnd | null;
  /** Why it failed, when it did. */
  reason?: string;
  usage?: Record<string, unknown>;
}

const NOTHING: ClaudeEvent = { commandIds: [], started: false, end: null };

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function resultEvent(data: Record<string, unknown>): ClaudeEvent {
  const commandIds = stringList(data.user_message_uuids);
  const usage = typeof data.usage === 'object' && data.usage !== null ? (data.usage as Record<string, unknown>) : undefined;
  const terminal = typeof data.terminal_reason === 'string' ? data.terminal_reason : '';
  if (terminal.startsWith('aborted')) return { commandIds, started: false, end: 'interrupted', usage };
  if (data.is_error !== true) return { commandIds, started: false, end: 'completed', usage };
  const text = typeof data.result === 'string' && data.result !== '' ? data.result : stringList(data.errors)[0];
  return { commandIds, started: false, end: 'failed', reason: text ?? String(data.subtype ?? 'error'), usage };
}

export function readClaudeEvent(data: Record<string, unknown>): ClaudeEvent {
  if (data.type === 'result') return resultEvent(data);
  if (data.type !== 'command_lifecycle' || typeof data.command_uuid !== 'string') return NOTHING;
  const commandIds = [data.command_uuid];
  if (data.state === 'started') return { commandIds, started: true, end: null };
  if (data.state === 'completed') return { commandIds, started: false, end: 'completed' };
  if (data.state === 'cancelled') return { commandIds, started: false, end: 'interrupted' };
  return NOTHING;
}

/**
 * What made `claude` begin a turn for a schedule (`loop_wakeup`: a `ScheduleWakeup`; `schedule_wakeup`: a `CronCreate` job),
 * or null for any other line. It is told by the turn's `started`, under an ID no message of ours has, before `init`.
 */
export function wakeupSourceOf(data: Record<string, unknown>): string | null {
  if (data.type !== 'command_lifecycle' || data.state !== 'started') return null;
  return typeof data.wakeup_source === 'string' ? data.wakeup_source : null;
}

/** The list of background tasks, which `claude` sends whole each time it changes; null for any other line. */
export function backgroundTasksOf(data: Record<string, unknown>): { id: string; description: string }[] | null {
  if (data.type !== 'system' || data.subtype !== 'background_tasks_changed' || !Array.isArray(data.tasks)) return null;
  return data.tasks.flatMap((task: { task_id?: unknown; description?: unknown }) => (
    typeof task?.task_id === 'string' ? [{ id: task.task_id, description: String(task.description ?? task.task_id).slice(0, 200) }] : []
  ));
}

/** A question or a permission request: `claude` waits until it is answered. */
export function requestIdOf(data: Record<string, unknown>): string | null {
  return data.type === 'control_request' && typeof data.request_id === 'string' ? data.request_id : null;
}

export function denyResponse(message: string): Record<string, unknown> {
  return { behavior: 'deny', message };
}

/** The line that answers a permission request (`can_use_tool`). */
export function controlResponseLine(requestId: string, response: Record<string, unknown>): Record<string, unknown> {
  return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } };
}

/** The answer to a request of any other kind, which this version never asks for. */
export function controlErrorLine(requestId: string): Record<string, unknown> {
  return { type: 'control_response', response: { subtype: 'error', request_id: requestId, error: 'azito does not handle this request' } };
}

export function isToolRequest(data: Record<string, unknown>): boolean {
  return (data.request as { subtype?: unknown } | undefined)?.subtype === 'can_use_tool';
}

/** An answer to a `title:…` request, whatever it says. */
export function isTitleAnswer(data: Record<string, unknown>): boolean {
  if (data.type !== 'control_response') return false;
  const requestId = (data.response as { request_id?: unknown } | null | undefined)?.request_id;
  return typeof requestId === 'string' && requestId.startsWith('title:');
}

/** The title `claude` answered a `title:…` request with; null for any other line, a failure, or no title. */
export function titleFromControlResponse(data: Record<string, unknown>): string | null {
  if (!isTitleAnswer(data)) return null;
  const answer = data.response as { subtype?: unknown; response?: unknown };
  if (answer.subtype !== 'success') return null;
  const body = answer.response as { title?: unknown } | null | undefined;
  const title = body && typeof body === 'object' ? body.title : null;
  return typeof title === 'string' ? title : null;
}
