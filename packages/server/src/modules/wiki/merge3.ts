// Three-way merge of line lists: what `theirs` changed since `base`, put onto `ours`.
import { diffLines } from '@azito/shared';

interface Hunk {
  /** The lines of `base` replaced: [start, end). Equal for an insertion. */
  start: number;
  end: number;
  lines: string[];
}

function hunksOf(base: string, changed: string): Hunk[] {
  const hunks: Hunk[] = [];
  let at = 0;
  let open: Hunk | null = null;
  for (const line of diffLines(base, changed)) {
    if (line.type === 'same') {
      open = null;
      at++;
      continue;
    }
    if (!open) hunks.push(open = { start: at, end: at, lines: [] });
    if (line.type === 'add') open.lines.push(line.text);
    else open.end = ++at;
  }
  return hunks;
}

/** Touching hunks count: two changes next to each other are not independent. */
const overlaps = (a: Hunk, b: Hunk): boolean => a.start <= b.end && b.start <= a.end;
const same = (a: Hunk, b: Hunk): boolean => a.start === b.start && a.end === b.end && a.lines.join('\n') === b.lines.join('\n');

/**
 * Null when the two sides touch the same lines, unless `preferTheirs` settles those for `theirs`.
 * The result ends with a newline like a page body (empty for no lines).
 */
export function merge3(base: string, ours: string, theirs: string, preferTheirs = false): string | null {
  const theirHunks = hunksOf(base, theirs);
  let ourHunks = hunksOf(base, ours).filter((o) => !theirHunks.some((t) => same(o, t)));
  if (ourHunks.some((o) => theirHunks.some((t) => overlaps(o, t)))) {
    if (!preferTheirs) return null;
    ourHunks = ourHunks.filter((o) => !theirHunks.some((t) => overlaps(o, t)));
  }
  const lines = base === '' ? [] : base.replace(/\n$/, '').split('\n');
  for (const hunk of [...ourHunks, ...theirHunks].sort((a, b) => b.start - a.start || b.end - a.end)) {
    lines.splice(hunk.start, hunk.end - hunk.start, ...hunk.lines);
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}
