import { matchLines } from './matchLines';

export type LineEnding = '\n' | '\r\n' | '\r';
export type LineEndingKind = 'lf' | 'crlf' | 'cr' | 'mixed';

export const LINE_ENDING_NAMES: Record<LineEnding, string> = { '\n': 'LF', '\r\n': 'CRLF', '\r': 'CR' };

/** The lines of a text and what ends each one; the last line has no ending, so `endings` is one shorter. */
export function splitLines(text: string): { lines: string[]; endings: LineEnding[] } {
  const parts = text.split(/(\r\n|\r|\n)/);
  return {
    lines: parts.filter((_, index) => index % 2 === 0),
    endings: parts.filter((_, index) => index % 2 === 1) as LineEnding[],
  };
}

/** A text as the editors hold it: every line ending is LF. */
export function toLF(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

/** `lf` also for a text with no line ending at all. */
export function lineEndingKind(text: string): LineEndingKind {
  const crlf = text.includes('\r\n');
  const cr = /\r(?!\n)/.test(text);
  const lf = /(?<!\r)\n/.test(text);
  if (Number(crlf) + Number(cr) + Number(lf) > 1) return 'mixed';
  if (crlf) return 'crlf';
  return cr ? 'cr' : 'lf';
}

export interface RestoredText {
  text: string;
  /** Set when the lines of a mixed file could not be told apart: every line was given this ending. */
  unified: LineEnding | null;
}

function mostUsed(endings: readonly LineEnding[]): LineEnding {
  const counts = new Map<LineEnding, number>();
  for (const ending of endings) counts.set(ending, (counts.get(ending) ?? 0) + 1);
  // Among equals, the one seen first.
  return [...counts].reduce((best, next) => (next[1] > best[1] ? next : best))[0];
}

/**
 * For each edited line, the line of the original it takes its ending from, or -1. An unchanged line is itself; within a
 * replaced block, the lines take over from the removed ones in order.
 */
function sourceLines(matches: Int32Array, before: number): Int32Array {
  const sources = Int32Array.from(matches);
  let nextBefore = 0;
  for (let start = 0; start < sources.length;) {
    if (sources[start] >= 0) { nextBefore = sources[start++] + 1; continue; }
    let end = start;
    while (end < sources.length && sources[end] < 0) end++;
    const removedUpTo = end < sources.length ? sources[end] : before;
    for (let index = start; index < end && nextBefore < removedUpTo; index++) sources[index] = nextBefore++;
    start = end;
  }
  return sources;
}

function joinMixed(base: string, lines: readonly string[]): RestoredText {
  const original = splitLines(base);
  const matches = matchLines(original.lines, lines);
  const fallback = mostUsed(original.endings);
  if (!matches) return { text: lines.join(fallback), unified: fallback };
  const sources = sourceLines(matches, original.lines.length);
  const parts: string[] = [];
  let above = fallback;
  for (let index = 0; index < lines.length - 1; index++) {
    // An added line, and the former last line, have no ending of their own: they take the one of the line above.
    let ending = original.endings[sources[index]] ?? above;
    // A CR followed by an empty line ended with LF would read as one CRLF, and the empty line would be gone.
    if (above === '\r' && index > 0 && lines[index] === '' && ending === '\n') ending = '\r';
    parts.push(lines[index], ending);
    above = ending;
  }
  parts.push(lines[lines.length - 1]);
  return { text: parts.join(''), unified: null };
}

/** The last matching of a mixed file: asking about a save and then making it need the same one. */
let lastMixed: { base: string; edited: string; result: RestoredText } | null = null;

/**
 * The edited text with the line endings of the file it was read from. Only the endings are decided here: the lines are
 * always those of `edited`. A file that only has CR is written with LF once changed.
 */
export function restoreLineEndings(base: string, edited: string): RestoredText {
  const target = toLF(edited);
  if (target === toLF(base)) return { text: base, unified: null };
  const kind = lineEndingKind(base);
  if (kind === 'mixed') {
    if (lastMixed?.base !== base || lastMixed.edited !== edited) lastMixed = { base, edited, result: joinMixed(base, target.split('\n')) };
    return lastMixed.result;
  }
  return { text: kind === 'crlf' ? target.split('\n').join('\r\n') : target, unified: null };
}
