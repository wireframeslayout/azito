// Where a text that is being sent stands in the text being written, followed through the edits made meanwhile.

export interface Span {
  start: number;
  end: number;
}

/** The part of `before` that was replaced to make `after`. `selected` is what was selected when the edit was made. */
function replacedPart(before: string, after: string, selected?: Span): Span {
  if (selected) {
    const head = before.slice(0, selected.start);
    const tail = before.slice(selected.end);
    if (after.length >= head.length + tail.length && after.startsWith(head) && after.endsWith(tail)) return selected;
  }
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  const most = Math.min(before.length, after.length) - head;
  while (tail < most && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  return { start: head, end: before.length - tail };
}

/** Where `span` of `before` stands in `after`, or null when the edit reached into it. */
export function followSpan(span: Span, before: string, after: string, selected?: Span): Span | null {
  // Replacing a selection is an edit of it even when the result reads like something added after it.
  if (selected && selected.start < span.end && selected.end > span.start) return null;
  if (before === after) return span;
  const replaced = replacedPart(before, after, selected);
  if (replaced.start >= span.end) return span;
  if (replaced.end <= span.start) {
    const moved = after.length - before.length;
    return { start: span.start + moved, end: span.end + moved };
  }
  return null;
}

/** Whether whitespace stands between `before` and `after` where they meet. */
const isApart = (before: string, after: string): boolean => before === '' || after === '' || /\s$/.test(before) || /^\s/.test(after);

/** `text` with the sent span replaced by `rest`, keeping what was written around it. */
export function withoutSpan(text: string, { start, end }: Span, rest: string): string {
  const before = text.slice(0, start);
  const sent = text.slice(start, end);
  const after = text.slice(end);
  // Made part of a longer word: not the text that was sent any more.
  if (!isApart(before, sent) || !isApart(sent, after)) return text;
  if (rest) return `${before}${rest}${after}`;
  if (before === '') return after.trimStart();
  if (after === '') return before.trimEnd();
  return `${before}${after.trimStart()}`;
}
