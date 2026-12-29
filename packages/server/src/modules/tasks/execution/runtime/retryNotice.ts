/**
 * The notice Claude Code shows in an empty input after it lost the connection to the model. No key clears it, so read as a draft it would
 * keep the session from ever being continued.
 */
export const CLAUDE_RETRY_NOTICE = 'Send a message to try again';

/** The head of the block Claude writes for a failed request: a mark, then `API Error:`. A sent message (`❯`, `>`) that says so is not one. */
const API_ERROR_HEAD = /^[^\sA-Za-z0-9❯>]\s+API Error:/;

/**
 * Whether the last block of the conversation above the input is a failed request. Blank and indented lines (a wrapped rest, the hints
 * aligned to the right) are passed over: the first line from column 0 heads the block.
 */
function followsApiError(lines: string[], inputTop: number): boolean {
  const head = lines.slice(0, inputTop).reverse().find((line) => /^\S/.test(line));
  return head !== undefined && API_ERROR_HEAD.test(head);
}

/** What a one-line input holding the notice's words is on a screen without attributes: the notice right after a failed request, else it cannot be told. */
export function retryNoticeState(lines: string[], inputTop: number): 'empty' | 'ambiguous' {
  return followsApiError(lines, inputTop) ? 'empty' : 'ambiguous';
}
