import { codePointName } from './codePointName';

export interface DiffLine {
  type: 'same' | 'add' | 'remove';
  text: string;
}

/** Above this many cells the middle is reported as replaced as a whole instead of being matched line by line. */
const MAX_CELLS = 4_000_000;

export function splitLines(text: string): string[] {
  if (text === '') return [];
  return text.replace(/\n$/, '').split('\n');
}

/** Longest common subsequence of two line lists. */
function diffMiddle(a: string[], b: string[]): DiffLine[] {
  const whole = [...a.map((text): DiffLine => ({ type: 'remove', text })), ...b.map((text): DiffLine => ({ type: 'add', text }))];
  if (a.length * b.length > MAX_CELLS) return whole;
  const width = b.length + 1;
  const table = new Int32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ type: 'same', text: a[i] }); i++; j++; }
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) out.push({ type: 'remove', text: a[i++] });
    else out.push({ type: 'add', text: b[j++] });
  }
  return [...out, ...whole.slice(i, a.length), ...whole.slice(a.length + j)];
}

/** The two texts as lines, with how many are alike at the start and at the end: only what is between is matched. */
function trimmed(before: string, after: string): { a: string[]; b: string[]; start: number; end: number } {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { a, b, start, end };
}

/** What matching the two costs, so that a caller can tell beforehand that it is too much. */
export function diffCells(before: string, after: string): number {
  const { a, b, start, end } = trimmed(before, after);
  return (a.length - start - end) * (b.length - start - end);
}

export function diffLines(before: string, after: string): DiffLine[] {
  const { a, b, start, end } = trimmed(before, after);
  const same = (text: string): DiffLine => ({ type: 'same', text });
  return [
    ...a.slice(0, start).map(same),
    ...diffMiddle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a.slice(a.length - end).map(same),
  ];
}

export function changedLines(before: string, after: string): { added: string[]; removed: string[] } {
  const diff = diffLines(before, after);
  return {
    added: diff.filter((l) => l.type === 'add').map((l) => l.text),
    removed: diff.filter((l) => l.type === 'remove').map((l) => l.text),
  };
}

export interface DiffFlags {
  /** The line differs from a removed one only in spaces. */
  whitespaceOnly?: true;
  /** Invisible characters and spaces that look like an ordinary one, as `U+XXXX`. */
  unusualCharacters?: string[];
  trailingWhitespace?: true;
}

export type AnnotatedDiffLine = DiffLine & { flags?: DiffFlags };

const UNUSUAL = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u2800]|(?!\t)\p{Cc}/gu;
const withoutSpaces = (text: string): string => text.replace(/\s+/g, '');

/** The difference with marks for what the eye cannot tell. */
export function annotatedDiff(before: string, after: string): AnnotatedDiffLine[] {
  const diff = diffLines(before, after);
  const changed = (type: DiffLine['type']): Set<string> => new Set(diff.filter((l) => l.type === type).map((l) => withoutSpaces(l.text)));
  const added = changed('add');
  const removed = changed('remove');
  return diff.map((line) => {
    if (line.type === 'same') return line;
    const flags: DiffFlags = {};
    if ((line.type === 'add' ? removed : added).has(withoutSpaces(line.text))) flags.whitespaceOnly = true;
    const unusual = [...new Set(line.text.match(UNUSUAL) ?? [])].map(codePointName);
    if (unusual.length > 0) flags.unusualCharacters = unusual;
    if (/\s$/.test(line.text)) flags.trailingWhitespace = true;
    return Object.keys(flags).length > 0 ? { ...line, flags } : line;
  });
}
