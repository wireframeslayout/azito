/** A reference to cells; `null` rows or columns mean "the whole column / row". */
export interface Reference { sheet: string | null; top: number | null; bottom: number | null; left: number | null; right: number | null }

export type Node =
  | { type: 'literal'; value: number | string | boolean }
  | { type: 'ref'; ref: Reference }
  | { type: 'unary'; operator: '-' | '+' | '%'; operand: Node }
  | { type: 'binary'; operator: string; left: Node; right: Node }
  | { type: 'call'; name: string; args: Node[] };

type Token =
  | { type: 'literal'; value: number | string | boolean }
  | { type: 'ref'; ref: Reference }
  | { type: 'name'; name: string }
  | { type: 'punct'; text: string };

const SHEET = String.raw`(?:'((?:[^']|'')+)'!|([\p{L}\p{N}_.]+)!)?`;
const CELL = String.raw`\$?([A-Za-z]{1,3})\$?(\d+)`;
const AREA = new RegExp(`^${SHEET}(?:${CELL}(?::${CELL})?|\\$?([A-Za-z]{1,3}):\\$?([A-Za-z]{1,3})|\\$?(\\d+):\\$?(\\d+))(?![\\p{L}\\p{N}_!(])`, 'u');

const column = (letters: string): number => [...letters.toUpperCase()].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;
const sorted = (a: number, b: number): [number, number] => a <= b ? [a, b] : [b, a];

function reference(match: RegExpExecArray): Reference {
  const [, quoted, plain, c1, r1, c2, r2, cFrom, cTo, rFrom, rTo] = match;
  const sheet = quoted?.replace(/''/g, "'") ?? plain ?? null;
  if (cFrom) { const [left, right] = sorted(column(cFrom), column(cTo)); return { sheet, top: null, bottom: null, left, right }; }
  if (rFrom) { const [top, bottom] = sorted(Number(rFrom) - 1, Number(rTo) - 1); return { sheet, top, bottom, left: null, right: null }; }
  const [top, bottom] = sorted(Number(r1) - 1, Number(r2 ?? r1) - 1);
  const [left, right] = sorted(column(c1), column(c2 ?? c1));
  return { sheet, top, bottom, left, right };
}

/** Reads an area such as `D1:D2`; `null` when it is not one with known corners. */
export function parseArea(text: string): { top: number; bottom: number; left: number; right: number } | null {
  const match = AREA.exec(text);
  if (!match || match[0] !== text) return null;
  const { top, bottom, left, right } = reference(match);
  return top === null || bottom === null || left === null || right === null ? null : { top, bottom, left, right };
}

/** Splits a formula into tokens; `null` for anything outside what this reads (names with `[`, `{` arrays, errors). */
export function tokenize(formula: string): Token[] | null {
  const tokens: Token[] = [];
  let rest = formula.replace(/^=/, '').trim();
  while (rest) {
    let match: RegExpExecArray | null;
    if ((match = /^"((?:[^"]|"")*)"/.exec(rest))) tokens.push({ type: 'literal', value: match[1].replace(/""/g, '"') });
    else if ((match = AREA.exec(rest))) tokens.push({ type: 'ref', ref: reference(match) });
    else if ((match = /^(\d+(\.\d*)?|\.\d+)([Ee][+-]?\d+)?/.exec(rest))) tokens.push({ type: 'literal', value: Number(match[0]) });
    else if ((match = /^[\p{L}_\\][\p{L}\p{N}_.]*/u.exec(rest))) {
      const upper = match[0].toUpperCase();
      tokens.push(upper === 'TRUE' || upper === 'FALSE' ? { type: 'literal', value: upper === 'TRUE' } : { type: 'name', name: upper });
    } else if ((match = /^(<>|<=|>=|[-+*/^&=<>(),%])/.exec(rest))) tokens.push({ type: 'punct', text: match[0] });
    else return null;
    rest = rest.slice(match[0].length).trimStart();
  }
  return tokens;
}

/** The cells a formula reads, or `null` when that cannot be told from its text (a defined name, INDIRECT, OFFSET). */
export function references(formula: string): Reference[] | null {
  const tokens = tokenize(formula);
  if (!tokens) return null;
  const found: Reference[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.type === 'ref') found.push(token.ref);
    if (token.type !== 'name') continue;
    const next = tokens[index + 1];
    if (next?.type !== 'punct' || next.text !== '(' || token.name === 'INDIRECT' || token.name === 'OFFSET') return null;
  }
  return found;
}

/** Excel's precedence, loosest first. Unary minus binds tighter than `^` (`-2^2` is 4). */
const LEVELS = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];

/** `null` when the formula is not one this reads: it is then left to the application that opens the file. */
export function parseFormula(formula: string): Node | null {
  const tokens = tokenize(formula);
  if (!tokens) return null;
  let position = 0;
  let depth = 0;
  const is = (text: string): boolean => { const token = tokens[position]; return token?.type === 'punct' && token.text === text; };
  const fail = (): never => { throw new SyntaxError('Unsupported formula'); };
  const expect = (text: string): void => { if (!is(text)) fail(); position++; };

  const primary = (): Node => {
    const token = tokens[position++];
    if (!token) return fail();
    if (token.type === 'literal' || token.type === 'ref') return token;
    if (token.type === 'punct') {
      if (token.text !== '(') return fail();
      const inner = expression(0);
      expect(')');
      return inner;
    }
    expect('(');
    const args: Node[] = [];
    while (!is(')')) {
      args.push(expression(0));
      if (!is(')')) expect(',');
    }
    position++;
    return { type: 'call', name: token.name.replace(/^_XLFN\./, ''), args };
  };
  const unary = (): Node => {
    if (++depth > 100) fail();
    let node: Node;
    if (is('-') || is('+')) {
      const operator = is('-') ? '-' as const : '+' as const;
      position++;
      node = { type: 'unary', operator, operand: unary() };
    } else node = primary();
    while (is('%')) { position++; node = { type: 'unary', operator: '%', operand: node }; }
    depth--;
    return node;
  };
  const expression = (level: number): Node => {
    if (level === LEVELS.length) return unary();
    let left = expression(level + 1);
    for (;;) {
      const token = tokens[position];
      if (token?.type !== 'punct' || !LEVELS[level].includes(token.text)) return left;
      position++;
      left = { type: 'binary', operator: token.text, left, right: expression(level + 1) };
    }
  };

  try {
    const node = expression(0);
    return position === tokens.length ? node : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
