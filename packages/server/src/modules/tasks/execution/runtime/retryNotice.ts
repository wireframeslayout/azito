/**
 * The notice Claude Code shows in an empty input after it lost the connection to the model. No key clears it, so read as a draft it would
 * keep the session from ever being continued.
 */
import { hasAttributes, lineCells } from './screenAttributes';

export const CLAUDE_RETRY_NOTICE = 'Send a message to try again';

/** The head of the block Claude writes for a failed request: a mark, then `API Error:`. A sent message (`❯`, `>`) that says so is not one. */
const API_ERROR_HEAD = /^[^\sA-Za-z0-9❯>]\s+API Error:/;

/** The whole notice is dim. The first cell may instead be the cursor, drawn inverse over it. */
function isDrawnAsNotice(output: string, row: number): boolean {
  const cells = lineCells(output, row);
  const at = cells.map((cell) => cell.char).join('').indexOf(CLAUDE_RETRY_NOTICE);
  if (at < 0) return false;
  const [first, ...rest] = cells.slice(at, at + CLAUDE_RETRY_NOTICE.length);
  return (first.dim || first.inverse) && rest.every((cell) => cell.dim);
}

/**
 * Whether the last block of the conversation above the input is a failed request. Blank and indented lines (a wrapped rest, the hints
 * aligned to the right) are passed over: the first line from column 0 heads the block.
 */
function followsApiError(lines: string[], inputTop: number): boolean {
  const head = lines.slice(0, inputTop).reverse().find((line) => /^\S/.test(line));
  return head !== undefined && API_ERROR_HEAD.test(head);
}

/**
 * What a one-line input holding the notice's words is. With attributes, they tell the notice from a draft. Without any, it is taken as the
 * notice only right after a failed request, and otherwise cannot be told.
 */
export function retryNoticeState(output: string, lines: string[], inputTop: number, row: number): 'empty' | 'filled' | 'ambiguous' {
  if (hasAttributes(output)) return isDrawnAsNotice(output, row) ? 'empty' : 'filled';
  return followsApiError(lines, inputTop) ? 'empty' : 'ambiguous';
}
