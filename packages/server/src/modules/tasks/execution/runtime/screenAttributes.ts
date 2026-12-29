/** The text attributes of a screen captured with its SGR sequences (`capture-pane -e`). */

export interface ScreenCell {
  char: string;
  dim: boolean;
  inverse: boolean;
}

const TOKEN = /\x1B\[([0-9;:]*)([a-zA-Z])|[^]/gu;
/** Introduce an extended colour, whose arguments (`5;n` / `2;r;g;b`) are not attributes. */
const EXTENDED_COLOUR = new Set([38, 48, 58]);

/** False for a capture that carries no attributes at all (misao's `pane.screen` gives the text only). */
export function hasAttributes(output: string): boolean {
  return /\x1B\[[0-9;:]*m/.test(output);
}

function applySgr(params: string, state: { dim: boolean; inverse: boolean }): { dim: boolean; inverse: boolean } {
  const codes = params.split(';').map(Number);
  let { dim, inverse } = state;
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    if (EXTENDED_COLOUR.has(code)) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
    else if (code === 0) { dim = false; inverse = false; }
    else if (code === 2) dim = true;
    else if (code === 22) dim = false;
    else if (code === 7) inverse = true;
    else if (code === 27) inverse = false;
  }
  return { dim, inverse };
}

/** The characters of line `row` with their attributes. The state is followed from the top: a sequence holds across lines. */
export function lineCells(output: string, row: number): ScreenCell[] {
  const cells: ScreenCell[] = [];
  let state = { dim: false, inverse: false };
  let line = 0;
  for (const [char, params, command] of output.matchAll(TOKEN)) {
    if (command !== undefined) {
      if (command === 'm') state = applySgr(params, state);
    } else if (char === '\n') {
      if (++line > row) break;
    } else if (line === row) {
      cells.push({ char, ...state });
    }
  }
  return cells;
}

/**
 * Whether everything between two frame lines of an input is dim, as Claude Code draws what nobody typed (a suggested next message, a
 * hint): the prompt mark and the sides of the frame aside. The first character may instead be the cursor, drawn inverse over it.
 */
export function isInputDrawnDim(output: string, frameTop: number, frameBottom: number): boolean {
  const cells: ScreenCell[] = [];
  for (let row = frameTop + 1; row < frameBottom; row++) cells.push(...lineCells(output, row).filter((cell) => /[^\s│]/u.test(cell.char)));
  if (/^[❯>]$/u.test(cells[0]?.char ?? '')) cells.shift();
  const [first, ...rest] = cells;
  return first !== undefined && (first.dim || (first.inverse && rest.length > 0)) && rest.every((cell) => cell.dim);
}
