import fs from 'node:fs';
import type { AskUserQuestionTail } from './TranscriptSource';
import { isRecord } from './entryHelpers';

/** How far back from the end of the file the AskUserQuestion calls are looked for. A call older than this is neither open nor answered as far as the hub can tell. */
export const ASK_USER_QUESTION_TAIL_BYTES = 256 * 1024;

const TOOL_NAME = 'AskUserQuestion';
/** Answered calls kept in the result: a few at most are ever in the window, the limit only bounds a pathological file. */
const MAX_ANSWERED_IDS = 64;

function contentBlocks(line: string): unknown[] {
  try {
    const record: unknown = JSON.parse(line);
    const message = isRecord(record) ? record.message : undefined;
    return isRecord(message) && Array.isArray(message.content) ? message.content : [];
  } catch {
    // A line that is not JSON (a write in progress at the end of the window) names no call.
    return [];
  }
}

/**
 * The AskUserQuestion calls in the tail of a Claude session file, read from the raw lines (not the normalized entries, which carry
 * neither the call's ID nor the whole input): the IDs of the calls that have a `tool_result`, and the last call that has none. Claude
 * Code writes the `tool_use` before the picker opens and the `tool_result` once it is answered, so a call with no result is the question
 * on screen (or one that was abandoned, which the caller checks against the pane).
 */
export function scanAskUserQuestionTail(text: string): AskUserQuestionTail {
  const calls: Array<{ toolUseId: string; input: unknown }> = [];
  const resultIds = new Set<string>();
  for (const line of text.split('\n')) {
    const mentionsCall = line.includes(TOOL_NAME) && line.includes('"tool_use"');
    const mentionsResult = line.includes('"tool_result"');
    if (!mentionsCall && !mentionsResult) continue;
    for (const block of contentBlocks(line)) {
      if (!isRecord(block)) continue;
      if (mentionsCall && block.type === 'tool_use' && block.name === TOOL_NAME && typeof block.id === 'string') calls.push({ toolUseId: block.id, input: block.input });
      if (mentionsResult && block.type === 'tool_result' && typeof block.tool_use_id === 'string') resultIds.add(block.tool_use_id);
    }
  }
  const answeredIds = calls.filter((call) => resultIds.has(call.toolUseId)).map((call) => call.toolUseId).slice(-MAX_ANSWERED_IDS);
  const open = calls.filter((call) => !resultIds.has(call.toolUseId)).at(-1) ?? null;
  return { answeredIds, open };
}

/** `scanAskUserQuestionTail` over the last `ASK_USER_QUESTION_TAIL_BYTES` of an open file (the first, possibly cut, line of the window is not read). */
export function readAskUserQuestionTail(fd: number, size: number): AskUserQuestionTail {
  const start = Math.max(0, size - ASK_USER_QUESTION_TAIL_BYTES);
  const buffer = Buffer.alloc(size - start);
  const read = fs.readSync(fd, buffer, 0, buffer.length, start);
  const text = buffer.toString('utf8', 0, read);
  return scanAskUserQuestionTail(start === 0 ? text : text.slice(text.indexOf('\n') + 1));
}
