import type { OutputRecord } from '../shared/sessionRunner/protocol';
import { isTitleAnswer } from '../shared/sessionRunner/records';

/** Kinds the hub records turns from. They are kept even when the output file is at its limit. */
export function isEssential(source: OutputRecord['source'], data: Record<string, unknown>): boolean {
  const { type, subtype } = data;
  if (source === 'runner') return true;
  return type === 'command_lifecycle' || type === 'result' || type === 'control_request' || type === 'control_response' || type === 'control_cancel_request'
    || type === 'conversation_reset' || (type === 'system' && subtype === 'init');
}

/** What the hub reads of a line: IDs, how it ended, whether it failed, usage. Text is cut, everything else left out. */
const KEPT_FIELDS = [
  'type', 'subtype', 'uuid', 'session_id', 'request_id', 'command_uuid', 'state', 'user_message_uuid', 'user_message_uuids',
  'is_error', 'terminal_reason', 'usage', 'code', 'signal', 'background', 'selfTurn', 'reason', 'instance', 'stderrTail', 'descriptions',
];
const MAX_TEXT = 2000;

const cut = (value: unknown): unknown => (typeof value === 'string' ? value.slice(-MAX_TEXT) : value);

export function shortened(data: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = { truncated: true };
  for (const field of KEPT_FIELDS) if (data[field] !== undefined) kept[field] = data[field];
  if (data.result !== undefined) kept.result = cut(data.result);
  if (data.stderrTail !== undefined) kept.stderrTail = cut(data.stderrTail);
  if (Array.isArray(data.errors)) kept.errors = data.errors.slice(0, 3).map(cut);
  const request = data.request as { subtype?: unknown; tool_name?: unknown } | undefined;
  if (request) kept.request = { subtype: request.subtype, tool_name: request.tool_name };
  // A title `claude` made: small, and the only thing of a `control_response` the hub still reads.
  const answer = data.response as { subtype?: unknown; request_id?: unknown; response?: { title?: unknown } } | undefined;
  if (answer && isTitleAnswer(data)) {
    const title = answer.response && typeof answer.response === 'object' && typeof answer.response.title === 'string'
      ? answer.response.title.slice(0, MAX_TEXT) : null;
    kept.response = { subtype: answer.subtype, request_id: answer.request_id, response: { title } };
  }
  return kept;
}
