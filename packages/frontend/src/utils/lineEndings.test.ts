import { describe, expect, it } from 'vitest';
import { lineEndingKind, restoreLineEndings, splitLines, toLF, type LineEnding } from './lineEndings';
import { matchLines } from './matchLines';

const restored = (base: string, edited: string) => restoreLineEndings(base, edited).text;

/** A small fixed-seed generator: a failure can be had again. */
function generator(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % below;
  };
}
type Random = ReturnType<typeof generator>;
// Few distinct lines, so that equal neighbours, empty lines and repeats are common.
const WORDS = ['', '', 'a', 'b', 'a b', '}', '\ufeffx', 'é'];
const ENDINGS: LineEnding[] = ['\n', '\r\n', '\r'];
const word = (random: Random) => WORDS[random(WORDS.length)];
function text(random: Random, endings: readonly LineEnding[]): string {
  let result = word(random);
  for (let count = random(9); count > 0; count--) result += endings[random(endings.length)] + word(random);
  return result;
}
function edit(random: Random, base: string): string {
  const lines = toLF(base).split('\n');
  for (let count = random(5); count > 0; count--) {
    const at = random(lines.length + 1);
    const action = random(3);
    if (action === 0) lines.splice(at, 0, word(random));
    else if (action === 1 && lines.length > 1) lines.splice(at, 1);
    else lines[Math.min(at, lines.length - 1)] = word(random);
  }
  return lines.join('\n');
}

describe('restoreLineEndings', () => {
  it('never changes what was written, whatever the endings', () => {
    const random = generator(685);
    const endingSets: LineEnding[][] = [ENDINGS, ['\n'], ['\r\n'], ['\r'], ['\n', '\r\n'], ['\n', '\r'], ['\r\n', '\r']];
    for (let round = 0; round < 60_000; round++) {
      const base = text(random, endingSets[random(endingSets.length)]);
      const edited = random(4) === 0 ? text(random, ['\n']) : edit(random, base);
      const result = restored(base, edited);
      if (toLF(result) !== edited) expect({ base, edited, got: toLF(result) }).toEqual({ base, edited, got: edited });
    }
  });

  it('gives a file of one kind back byte for byte, and changes only the edited line', () => {
    const random = generator(1);
    for (let round = 0; round < 20_000; round++) {
      const ending = ENDINGS[random(2)];
      const base = text(random, [ending]);
      if (restored(base, toLF(base)) !== base) expect(restored(base, toLF(base))).toBe(base);
      const lines = toLF(base).split('\n');
      const at = random(lines.length);
      lines[at] += '!';
      const expected = base.split(ending);
      expected[at] += '!';
      // A text without any ending is written with LF.
      const result = restored(base, lines.join('\n'));
      if (result !== expected.join(ending)) expect(result).toBe(expected.join(ending));
    }
  });

  it('keeps the file\'s kind for edited, added and pasted lines', () => {
    expect(restored('a\r\nb\r\n', 'a\nB\n')).toBe('a\r\nB\r\n');
    expect(restored('a\r\nb', 'a\nb\nc')).toBe('a\r\nb\r\nc');
    expect(restored('a\r\n', 'a\npasted\ntext\n')).toBe('a\r\npasted\r\ntext\r\n');
    expect(restored('a\r\n', toLF('a\r\npasted\r\n'))).toBe('a\r\npasted\r\n');
  });
  it('uses LF for an empty file and for a single line without an ending', () => {
    expect(restored('', 'a\nb')).toBe('a\nb');
    expect(restored('a', 'a\nb')).toBe('a\nb');
  });
  it('keeps a BOM and the presence of the final ending', () => {
    expect(restored('\ufeffa\r\nb', '\ufeffa\nc')).toBe('\ufeffa\r\nc');
    expect(restored('a\r\nb\r\n', 'a\nb')).toBe('a\r\nb');
    expect(restored('a\r\nb', 'a\nb\n')).toBe('a\r\nb\r\n');
  });
  it('writes a CR-only file with LF once it is changed, and as it was until then', () => {
    expect(restored('a\rb\r', 'a\nb\n')).toBe('a\rb\r');
    expect(restored('a\rb\r', 'a\nc\n')).toBe('a\nc\n');
  });

  const mixed = 'one\r\ntwo\nthree\r\nfour\nfive';
  it.each([
    ['nothing changed', 'one\ntwo\nthree\nfour\nfive', mixed],
    ['a changed line keeps its ending', 'one\nTWO\nthree\nfour\nfive', 'one\r\nTWO\nthree\r\nfour\nfive'],
    ['an added line follows the line above', 'one\nnew\ntwo\nthree\nfour\nfive', 'one\r\nnew\r\ntwo\nthree\r\nfour\nfive'],
    ['a line added at the top follows the majority, the first among equals', 'new\none\ntwo\nthree\nfour\nfive', 'new\r\none\r\ntwo\nthree\r\nfour\nfive'],
    ['a removed line takes its ending with it', 'one\nthree\nfour\nfive', 'one\r\nthree\r\nfour\nfive'],
    ['a replaced block takes over in order', 'one\nx\ny\nfour\nfive', 'one\r\nx\ny\r\nfour\nfive'],
    ['more lines than were replaced follow the line above', 'one\nx\ny\nz\nfour\nfive', 'one\r\nx\ny\r\nz\r\nfour\nfive'],
    ['the former last line follows the line above', 'one\ntwo\nthree\nfour\nfive\nsix', 'one\r\ntwo\nthree\r\nfour\nfive\nsix'],
    ['edits far apart leave the rest alone', 'ONE\ntwo\nthree\nfour\nFIVE', 'ONE\r\ntwo\nthree\r\nfour\nFIVE'],
  ])('in a mixed file: %s', (_name, edited, expected) => {
    expect(restored(mixed, edited)).toBe(expected);
  });
  it('gives the mixed file back when an edit is undone', () => {
    restored(mixed, 'one\nthree');
    expect(restored(mixed, toLF(mixed))).toBe(mixed);
  });
  it('keeps the empty line after a lone CR', () => {
    const result = restored('a\rx\r\n\nb', 'a\n\nb');
    expect(toLF(result)).toBe('a\n\nb');
  });

  it('says so when a mixed file is rewritten too much to tell its lines apart', () => {
    // Four lines said over and over: no line marks a place, and the two orders have little in common.
    let state = 7;
    // The top bits: the low ones of this generator repeat after a short while.
    const lines = () => Array.from({ length: 40_000 }, () => ['', '}', 'a', 'return;'][(state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 30]);
    const base = lines().map((line, index) => line + (index % 3 === 0 ? '\n' : '\r\n')).join('');
    const started = performance.now();
    const result = restoreLineEndings(base, lines().slice(1).join('\n'));
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(result.unified).toBe('\r\n');
    expect(splitLines(result.text).endings.every((ending) => ending === '\r\n')).toBe(true);
  });
  it('matches a large mixed file with edits throughout', () => {
    const lines = Array.from({ length: 40_000 }, (_, index) => `line ${index}`);
    const base = lines.map((line, index) => line + (index % 3 === 0 ? '\n' : '\r\n')).join('');
    const edited = lines.map((line, index) => (index % 10 === 0 ? `changed ${index}` : line));
    const result = restoreLineEndings(base, `${edited.join('\n')}\n`);
    expect(result.unified).toBeNull();
    expect(result.text).toBe(edited.map((line, index) => line + (index % 3 === 0 ? '\n' : '\r\n')).join(''));
  });
});

describe('matchLines', () => {
  it('pairs equal lines in order, the longest run where no line marks a place', () => {
    const random = generator(42);
    let unmarked = 0;
    for (let round = 0; round < 20_000; round++) {
      const a = Array.from({ length: random(12) }, () => String(random(4)));
      const b = Array.from({ length: random(12) }, () => String(random(4)));
      const matches = matchLines(a, b)!;
      let last = -1;
      let count = 0;
      matches.forEach((source, index) => {
        if (source < 0) return;
        if (source <= last || a[source] !== b[index]) expect({ a, b, matches: [...matches] }).toBeNull();
        last = source;
        count++;
      });
      // Lines that stayed in place, and lines each side has once, are settled first: without either, nothing is.
      let head = 0;
      while (head < a.length && head < b.length && a[head] === b[head]) head++;
      let tail = 0;
      while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
      const inPlace = a.length === b.length && a.slice(head, a.length - tail).some((line, index) => line === b[head + index]);
      const once = (lines: string[], line: string) => lines.indexOf(line) >= 0 && lines.indexOf(line) === lines.lastIndexOf(line);
      if (inPlace || a.some((line) => once(a, line) && once(b, line))) continue;
      unmarked++;
      let row = new Array<number>(b.length + 1).fill(0);
      for (const line of a) {
        const next = [0];
        b.forEach((other, index) => next.push(line === other ? row[index] + 1 : Math.max(row[index + 1], next[index])));
        row = next;
      }
      if (count !== row[b.length]) expect({ a, b, count }).toEqual({ a, b, count: row[b.length] });
    }
    expect(unmarked).toBeGreaterThan(5_000);
  });
});

describe('lineEndingKind', () => {
  it.each([['', 'lf'], ['a', 'lf'], ['a\nb', 'lf'], ['a\r\nb', 'crlf'], ['a\rb', 'cr'], ['a\r\nb\n', 'mixed'], ['a\rb\n', 'mixed']])('%j is %s', (value, kind) => {
    expect(lineEndingKind(value)).toBe(kind);
  });
});
