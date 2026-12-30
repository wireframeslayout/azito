import { splitLines, type LineEnding } from './lineEndings';

/** `eol`: the same line with another ending. */
export type DiffLine =
  | { kind: 'same' | 'added' | 'removed'; text: string }
  | ({ kind: 'eol'; text: string } & EndingChange);

export interface EndingChange { before: LineEnding; after: LineEnding }

const MAX_LINES = 20_000;
const MAX_CELLS = 1_000_000;

/** The change when every line of one text ends one way and every line of the other another way. */
export function wholeEndingChange(before: string, after: string): EndingChange | null {
  const [left, right] = [before, after].map((text) => new Set(splitLines(text).endings));
  if (left.size !== 1 || right.size !== 1) return null;
  const change = { before: [...left][0], after: [...right][0] };
  return change.before === change.after ? null : change;
}

/**
 * Computes a bounded line diff; returns null when its work budget would be exceeded.
 * The unchanged head and tail are matched directly, so the quadratic budget applies only to the changed middle.
 */
export function lineDiff(before: string, after: string): DiffLine[] | null {
  const { lines: left, endings: leftEndings } = splitLines(before);
  const { lines: right, endings: rightEndings } = splitLines(after);
  // A last line has no ending to compare: the empty line after the other one already shows that.
  const matched = (i: number, j: number): DiffLine => {
    const from = leftEndings[i];
    const to = rightEndings[j];
    return from && to && from !== to ? { kind: 'eol', text: left[i], before: from, after: to } : { kind: 'same', text: left[i] };
  };
  if (left.length > MAX_LINES || right.length > MAX_LINES) return null;
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) { leftEnd--; rightEnd--; }
  const rows = leftEnd - start;
  const cols = rightEnd - start;
  if (rows * cols > MAX_CELLS) return null;
  const width = cols + 1;
  const lengths = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      const index = i * width + j;
      lengths[index] = left[start + i] === right[start + j] ? 1 + lengths[(i + 1) * width + j + 1] : Math.max(lengths[(i + 1) * width + j], lengths[index + 1]);
    }
  }
  const result: DiffLine[] = left.slice(0, start).map((_, index) => matched(index, index));
  let i = 0; let j = 0;
  while (i < rows && j < cols) {
    if (left[start + i] === right[start + j]) { result.push(matched(start + i, start + j)); i++; j++; }
    else if (lengths[(i + 1) * width + j] >= lengths[i * width + j + 1]) result.push({ kind: 'removed', text: left[start + i++] });
    else result.push({ kind: 'added', text: right[start + j++] });
  }
  while (i < rows) result.push({ kind: 'removed', text: left[start + i++] });
  while (j < cols) result.push({ kind: 'added', text: right[start + j++] });
  for (let k = leftEnd; k < left.length; k++) result.push(matched(k, rightEnd + k - leftEnd));
  return result;
}
