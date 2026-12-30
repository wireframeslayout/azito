import { describe, expect, it } from 'vitest';
import { restoreLineEndings, splitLines, type LineEnding } from './lineEndings';

const restored = (base: string, edited: string) => restoreLineEndings(base, edited).text;

describe('untouched lines of a mixed file', () => {
  it('keeps a line that moved down past a new empty line', () => {
    expect(restored('zero\none\r\n\nlast\r\n', 'zero\n\none\nmemo\nlast\n')).toBe('zero\n\none\r\nmemo\nlast\r\n');
  });
  it('keeps a line that stayed where it was between two changed ones', () => {
    expect(restored('a\r\nb\nc\nd\r\ne\n', 'a\nd\nc\nb\ne\n')).toBe('a\r\nd\nc\nb\r\ne\n');
  });

  it('keeps the ending of every line that was not touched and reads like no other', () => {
    let state = 1122;
    const random = (below: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return (state >>> 8) % below;
    };
    let made = 0;
    // Three lines in ten read like others: empty, or a closing brace.
    const word = () => (random(10) < 3 ? (random(2) ? '' : '}') : `line ${made++}`);
    const changed: unknown[] = [];
    let checked = 0;
    for (let round = 0; round < 40_000; round++) {
      const before = Array.from({ length: 2 + random(10) }, word);
      const endings = before.slice(1).map((): LineEnding => (random(2) ? '\n' : '\r\n'));
      const base = before.map((line, index) => line + (endings[index] ?? '')).join('');
      // `from`: where an untouched line was.
      const after: Array<{ text: string; from: number | null }> = before.map((text, from) => ({ text, from }));
      for (let count = 1 + random(4); count > 0; count--) {
        const at = random(after.length + 1);
        const action = random(3);
        if (action === 0) after.splice(at, 0, { text: word(), from: null });
        else if (action === 1 && after.length > 1) after.splice(Math.min(at, after.length - 1), 1);
        else after[Math.min(at, after.length - 1)] = { text: word(), from: null };
      }
      // A removed text written again reads as that line moved: the two cannot be told apart from the texts.
      const stayed = new Set(after.map((line) => line.from));
      const removed = new Set(before.filter((_, from) => !stayed.has(from)));
      if (after.some((line) => line.from === null && removed.has(line.text))) continue;
      checked++;
      const edited = after.map((line) => line.text).join('\n');
      const got = splitLines(restored(base, edited)).endings;
      const once = (lines: readonly string[], text: string) => lines.indexOf(text) === lines.lastIndexOf(text);
      const texts = after.map((line) => line.text);
      after.forEach(({ text, from }, index) => {
        if (from === null || index >= got.length || from >= endings.length) return;
        if (!once(before, text) || !once(texts, text)) return;
        if (got[index] !== endings[from]) changed.push({ base, edited, line: text });
      });
    }
    expect(checked).toBeGreaterThan(20_000);
    expect({ count: changed.length, first: changed[0] }).toEqual({ count: 0, first: undefined });
  });

  it('works a result out once for the same file and text', () => {
    expect(restoreLineEndings('a\r\nb\nc', 'a\nx\nc')).toBe(restoreLineEndings('a\r\nb\nc', 'a\nx\nc'));
  });
});
