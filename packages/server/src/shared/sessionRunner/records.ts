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

/** The line that answers a control request. Only tool permission requests can be allowed or denied; others get an error. */
export function controlResponseLine(request: Record<string, unknown>, response: Record<string, unknown>): Record<string, unknown> {
  const inner = request.request as { subtype?: unknown } | undefined;
  const requestId = request.request_id;
  if (inner?.subtype === 'can_use_tool') {
    return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } };
  }
  return { type: 'control_response', response: { subtype: 'error', request_id: requestId, error: 'azito does not handle this request' } };
}
