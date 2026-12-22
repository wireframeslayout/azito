import fs from 'node:fs';
import { MAX_ANSWERED_IDS, MAX_UNANSWERED_CALLS, type AskUserQuestionTail, type HeldQuestionState } from './TranscriptSource';
import { isRecord } from './entryHelpers';

/** How far back from the end of the file the AskUserQuestion calls are looked for. A call older than this is neither open nor answered as far as the hub can tell. */
export const ASK_USER_QUESTION_TAIL_BYTES = 256 * 1024;

const TOOL_NAME = 'AskUserQuestion';

type OpenCall = NonNullable<AskUserQuestionTail['unanswered']>[number];

interface LineBlocks {
  /** `assistant` for a `tool_use` row, `user` for a `tool_result` row. */
  role: 'assistant' | 'user';
  blocks: unknown[];
}

/** The content blocks of a main-conversation line, or null: not JSON (a write in progress at the end of the window), a sub-agent's line, or neither an assistant nor a user row. */
function mainConversationBlocks(line: string): LineBlocks | null {
  try {
    const record: unknown = JSON.parse(line);
    if (!isRecord(record) || record.isSidechain === true) return null;
    if (record.type !== 'assistant' && record.type !== 'user') return null;
    const message = record.message;
    return isRecord(message) && Array.isArray(message.content) ? { role: record.type, blocks: message.content } : null;
  } catch {
    return null;
  }
}

/**
 * The AskUserQuestion calls in the tail of a Claude session file, read from the raw lines (not the normalized entries, which carry
 * neither the call's ID nor the whole input). Only the main conversation counts: a sub-agent's call (`isSidechain`) is not the question
 * on screen, and a `tool_use` is an assistant row's, a `tool_result` a user row's. Two things come back:
 * - `answeredIds`: every `tool_result`'s `tool_use_id` in the window, whatever the tool and wherever its call is. An answer is read from its
 *   own line, so it still closes a question whose call line was cut off by the window (or is huge)
 * - `unanswered`: the AskUserQuestion calls with no result, in execution order. Claude Code writes the `tool_use` before the picker opens
 *   and the `tool_result` once it is answered, so the first is the question being waited on, unless it was abandoned (the agent was killed
 *   and resumed) or the model asked several in one message (they run one after another). The caller tells which one the screen shows.
 * Both lists are capped (newest kept), and `truncated` says so: what is missing from a capped list is not known to be over. The question the
 * caller holds (`heldToolUseId`) is looked up apart from the caps and comes back as `held`.
 */
export function scanAskUserQuestionTail(text: string, heldToolUseId?: string): AskUserQuestionTail {
  const calls: OpenCall[] = [];
  const resultIds: string[] = [];
  for (const line of text.split('\n')) {
    const mentionsCall = line.includes(TOOL_NAME) && line.includes('"tool_use"');
    const mentionsResult = line.includes('"tool_result"');
    if (!mentionsCall && !mentionsResult) continue;
    const parsed = mainConversationBlocks(line);
    if (!parsed) continue;
    for (const block of parsed.blocks) {
      if (!isRecord(block)) continue;
      if (parsed.role === 'assistant' && mentionsCall && block.type === 'tool_use' && block.name === TOOL_NAME && typeof block.id === 'string') {
        calls.push({ toolUseId: block.id, input: block.input });
      }
      if (parsed.role === 'user' && mentionsResult && block.type === 'tool_result' && typeof block.tool_use_id === 'string') resultIds.push(block.tool_use_id);
    }
  }
  const answered = new Set(resultIds);
  const open = calls.filter((call) => !answered.has(call.toolUseId));
  return {
    answeredIds: [...answered].slice(-MAX_ANSWERED_IDS),
    unanswered: open.slice(-MAX_UNANSWERED_CALLS),
    truncated: answered.size > MAX_ANSWERED_IDS || open.length > MAX_UNANSWERED_CALLS,
    ...(heldToolUseId === undefined ? {} : { held: heldQuestionState(heldToolUseId, answered, open) }),
  };
}

function heldQuestionState(toolUseId: string, answered: Set<string>, open: OpenCall[]): HeldQuestionState {
  if (answered.has(toolUseId)) return 'answered';
  return open.some((call) => call.toolUseId === toolUseId) ? 'unanswered' : 'unknown';
}

/** `scanAskUserQuestionTail` over the last `ASK_USER_QUESTION_TAIL_BYTES` of an open file (the first, possibly cut, line of the window is not read). */
export function readAskUserQuestionTail(fd: number, size: number, heldToolUseId?: string): AskUserQuestionTail {
  const start = Math.max(0, size - ASK_USER_QUESTION_TAIL_BYTES);
  const buffer = Buffer.alloc(size - start);
  const read = fs.readSync(fd, buffer, 0, buffer.length, start);
  const text = buffer.toString('utf8', 0, read);
  return scanAskUserQuestionTail(start === 0 ? text : text.slice(text.indexOf('\n') + 1), heldToolUseId);
}
