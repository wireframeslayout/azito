import type { DiffLine } from './wikiTypes';

/** Unchanged lines kept around a change. */
const CONTEXT = 2;

export type DiffBlock = { type: 'lines'; lines: DiffLine[] } | { type: 'gap'; lines: DiffLine[] };

/** Long unchanged runs are folded into a gap that can be opened. */
export function foldDiff(lines: DiffLine[]): DiffBlock[] {
  const near = lines.map((_, i) => lines.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((l) => l.type !== 'same'));
  const blocks: DiffBlock[] = [];
  lines.forEach((line, i) => {
    const type = near[i] ? 'lines' : 'gap';
    const last = blocks[blocks.length - 1];
    if (last?.type === type) last.lines.push(line);
    else blocks.push({ type, lines: [line] });
  });
  return blocks;
}

/** The difference seen from the other side: what going back adds and removes. */
export function invertDiff(lines: DiffLine[]): DiffLine[] {
  const flipped = { same: 'same', add: 'remove', remove: 'add' } as const;
  return lines.map((line) => ({ type: flipped[line.type], text: line.text }));
}

export interface Attribute {
  type: DiffLine['type'];
  key: string;
  value: string;
  flags?: DiffLine['flags'];
}

/**
 * A proposal's difference is of the whole page file. Its header (between the first two `---`) becomes a list of the
 * attributes that differ, so that the lines shown are those of the body. Nothing that changed is left out.
 */
export function splitHeader(lines: DiffLine[]): { attributes: Attribute[]; body: DiffLine[] } {
  const fences = lines.flatMap((line, i) => (line.text === '---' ? [i] : [])).slice(0, 2);
  if (fences.length < 2 || fences[0] !== 0) return { attributes: [], body: lines };
  const attributes = lines.slice(1, fences[1]).flatMap((line): Attribute[] => {
    const at = line.text.indexOf(':');
    if (line.type === 'same' || at < 0) return [];
    // Only the separating space is dropped: a space at the end is something to see.
    const value = line.text.slice(at + 1).replace(/^ /, '').replace(/^"(.*)"$/, '$1');
    return [{ type: line.type, key: line.text.slice(0, at), value, ...(line.flags ? { flags: line.flags } : {}) }];
  });
  const after = lines.slice(fences[1] + 1);
  return { attributes, body: after[0]?.text === '' ? after.slice(1) : after };
}

export interface TextPiece {
  text: string;
  /** The `U+XXXX` name when the character is one that cannot be told apart by eye. */
  code?: string;
}

export function splitUnusual(text: string, codes: string[] | undefined): TextPiece[] {
  if (!codes?.length) return [{ text }];
  const chars = new Map(codes.map((code) => [String.fromCodePoint(parseInt(code.slice(2), 16)), code]));
  const pieces: TextPiece[] = [];
  for (const char of text) {
    const code = chars.get(char);
    const last = pieces[pieces.length - 1];
    if (code) pieces.push({ text: char, code });
    else if (last && !last.code) last.text += char;
    else pieces.push({ text: char });
  }
  return pieces;
}
