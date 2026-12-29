// The lines of `claude -p --output-format stream-json` as the common events.
import {
  backgroundTasksOf, isTitleAnswer, isToolRequest, readClaudeEvent, requestIdOf, titleFromControlResponse, wakeupSourceOf,
} from '../records';
import { cutText, keptFields, type HarnessEvent, type HarnessReader } from './HarnessEvents';

const QUESTION_TOOL = 'AskUserQuestion';
const TITLE_LIMIT = 2000;

function requestEvent(requestId: string, data: Record<string, unknown>): HarnessEvent {
  if (!isToolRequest(data)) return { kind: 'unanswerable', requestId };
  const request = data.request as { tool_name?: unknown; input?: unknown; permission_suggestions?: unknown };
  const tool = String(request.tool_name);
  return {
    kind: 'request',
    requestId,
    requestKind: tool === QUESTION_TOOL ? 'question' : 'permission',
    tool,
    input: typeof request.input === 'object' && request.input !== null ? (request.input as Record<string, unknown>) : null,
    suggestions: Array.isArray(request.permission_suggestions) ? (request.permission_suggestions as Record<string, unknown>[]) : [],
  };
}

function resultEvents(data: Record<string, unknown>): HarnessEvent[] {
  const { commandIds: ids, end, reason, usage } = readClaudeEvent(data);
  const ended: HarnessEvent = { kind: 'turn_ended', end: end!, reason: reason ?? null, reply: typeof data.result === 'string' ? data.result : '' };
  // The turn first: what the hub does with its end looks at the message that is still running.
  return ids.length > 0 ? [ended, { kind: 'commands', ids, started: false, end, reason, usage, released: false }] : [ended];
}

function lifecycleEvents(data: Record<string, unknown>): HarnessEvent[] {
  const { commandIds: ids, started, end } = readClaudeEvent(data);
  const events: HarnessEvent[] = ids.length > 0 ? [{ kind: 'commands', ids, started, end, released: end !== null }] : [];
  // The turn of a schedule is announced under an ID of its own.
  if (wakeupSourceOf(data) !== null) events.push({ kind: 'turn_began', schedule: { turnId: ids[0] ?? null } });
  return events;
}

function systemEvents(data: Record<string, unknown>): HarnessEvent[] {
  if (data.subtype === 'init') {
    const began: HarnessEvent = { kind: 'turn_began', schedule: null };
    return typeof data.session_id === 'string' ? [began, { kind: 'conversation', conversationId: data.session_id }] : [began];
  }
  const tasks = backgroundTasksOf(data);
  return tasks ? [{ kind: 'background', tasks }] : [];
}

function controlResponseEvents(data: Record<string, unknown>): HarnessEvent[] {
  if (isTitleAnswer(data)) return [{ kind: 'title', title: titleFromControlResponse(data) }];
  const answer = data.response as { subtype?: unknown; request_id?: unknown; error?: unknown } | null | undefined;
  if (typeof answer?.request_id !== 'string') return [];
  return [{ kind: 'mode_answer', requestId: answer.request_id, refused: answer.subtype === 'success' ? null : String(answer.error ?? 'refused') }];
}

function events(data: Record<string, unknown>): HarnessEvent[] {
  if (data.type === 'stream_event') return [{ kind: 'partial', data }];
  if (data.type === 'result') return resultEvents(data);
  if (data.type === 'command_lifecycle') return lifecycleEvents(data);
  if (data.type === 'system') return systemEvents(data);
  if (data.type === 'control_response') return controlResponseEvents(data);
  if (data.type === 'control_cancel_request' && typeof data.request_id === 'string') return [{ kind: 'request_cancelled', requestId: data.request_id }];
  const requestId = requestIdOf(data);
  return requestId ? [requestEvent(requestId, data)] : [];
}

function isEssential(data: Record<string, unknown>): boolean {
  const { type, subtype } = data;
  return type === 'command_lifecycle' || type === 'result' || type === 'control_request' || type === 'control_response' || type === 'control_cancel_request'
    || type === 'conversation_reset' || (type === 'system' && subtype === 'init');
}

/** What the hub reads of a line: IDs, how it ended, whether it failed, usage. Text is cut, everything else left out. */
const KEPT_FIELDS = [
  'type', 'subtype', 'uuid', 'session_id', 'request_id', 'command_uuid', 'state', 'user_message_uuid', 'user_message_uuids',
  'is_error', 'terminal_reason', 'usage', 'code', 'signal', 'background', 'selfTurn', 'reason', 'instance', 'stderrTail', 'descriptions',
];

function shortened(data: Record<string, unknown>): Record<string, unknown> {
  const kept = keptFields(data, KEPT_FIELDS);
  if (data.result !== undefined) kept.result = cutText(data.result);
  if (Array.isArray(data.errors)) kept.errors = data.errors.slice(0, 3).map(cutText);
  const request = data.request as { subtype?: unknown; tool_name?: unknown } | undefined;
  if (request) kept.request = { subtype: request.subtype, tool_name: request.tool_name };
  // A title `claude` made: small, and the only thing of a `control_response` the hub still reads.
  const answer = data.response as { subtype?: unknown; request_id?: unknown; response?: { title?: unknown } } | undefined;
  if (answer && isTitleAnswer(data)) {
    const title = answer.response && typeof answer.response === 'object' && typeof answer.response.title === 'string'
      ? answer.response.title.slice(0, TITLE_LIMIT) : null;
    kept.response = { subtype: answer.subtype, request_id: answer.request_id, response: { title } };
  }
  return kept;
}

export const claudeReader: HarnessReader = { events, isEssential, shortened };
