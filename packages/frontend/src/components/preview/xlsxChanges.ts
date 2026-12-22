import { cellKey, isError, type Book, type CellScalar, type SourceCell } from './xlsxBook';
import { createEvaluator } from './xlsxEvaluate';
import { references, type Reference } from './xlsxFormula';
import type { Sheets } from './xlsxSheets';

type GridSheet = Sheets[number];
type Cell = NonNullable<NonNullable<GridSheet['celldata']>[number]['v']>;

const gridCells = (sheet: GridSheet): Array<{ key: string; cell: Cell }> => (sheet.celldata ?? []).flatMap(({ r, c, v }) => v ? [{ key: cellKey(r, c), cell: v }] : []);

/** What a grid cell holds, as a source value. */
function gridValue(cell: Cell): CellScalar | undefined {
  if (cell.ct?.t === 'inlineStr' && cell.ct.s) return (cell.ct.s as Array<{ v?: unknown }>).map((run) => String(run.v ?? '')).join('');
  if (cell.v === undefined || cell.v === null) return undefined;
  if (cell.ct?.t === 'e') return { error: String(cell.v) };
  if (typeof cell.v === 'boolean') return cell.v;
  if (cell.ct?.t === 'n' && cell.v !== '' && Number.isFinite(Number(cell.v))) return Number(cell.v);
  return typeof cell.v === 'number' ? cell.v : String(cell.v);
}

/** What the user can change of a cell; a formula's value follows from other cells, so it does not count. */
const signature = (cell: Cell | undefined): string => !cell ? '' : cell.f ? `=${cell.f}` : String(gridValue(cell) ?? '');

interface Position { sheet: string; row: number; column: number }
const position = (sheet: string, key: string): Position => {
  const [row, column] = key.split(':').map(Number);
  return { sheet, row, column };
};

const covers = (ref: Reference, own: string, cell: Position): boolean => (ref.sheet ?? own) === cell.sheet
  && cell.row >= (ref.top ?? 0) && cell.row <= (ref.bottom ?? Infinity)
  && cell.column >= (ref.left ?? 0) && cell.column <= (ref.right ?? Infinity);

export interface FormulaState {
  sheet: string;
  key: string;
  cell: Cell;
  /** The formula and everything it reads are as they were: the file's own `<f>` and value stand. */
  untouched: boolean;
  /** For a touched formula: its value, or `undefined` when it cannot be known here. */
  value?: CellScalar;
}

/** Cells the user changed, by sheet. */
function changedCells(baseline: Sheets, current: Sheets): Array<{ sheet: string; key: string }> {
  const changed: Array<{ sheet: string; key: string }> = [];
  const names = new Set([...baseline, ...current].map((sheet) => sheet.name));
  for (const name of names) {
    const before = new Map(gridCells(baseline.find((sheet) => sheet.name === name) ?? { name, celldata: [] }).map((entry) => [entry.key, entry.cell]));
    const after = new Map(gridCells(current.find((sheet) => sheet.name === name) ?? { name, celldata: [] }).map((entry) => [entry.key, entry.cell]));
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      if (signature(before.get(key)) !== signature(after.get(key))) changed.push({ sheet: name, key });
    }
  }
  return changed;
}

/**
 * Where every formula of the current sheets stands against what was loaded: left alone, or affected by an edit (then
 * only a value this can compute itself is trusted, never the grid's own recalculation).
 */
export function formulaStates(source: Book, baseline: Sheets, current: Sheets, truncated = false): FormulaState[] {
  const changed = changedCells(baseline, current);
  const formulas = current.flatMap((sheet) => gridCells(sheet).filter(({ cell }) => cell.f).map(({ key, cell }) => ({
    sheet: sheet.name, key, cell, refs: references(cell.f!), untouched: true,
  })));
  const affected = new Set(changed.map((entry) => `${entry.sheet}!${entry.key}`));
  for (const formula of formulas) if (affected.has(`${formula.sheet}!${formula.key}`)) formula.untouched = false;
  // Spread from the changed cells to the formulas that read them, and on to the formulas that read those: each
  // formula leaves the waiting list once, so thousands of them do not multiply into passes.
  const queue = changed.map((entry) => position(entry.sheet, entry.key));
  let waiting = formulas.filter((formula) => formula.untouched);
  for (let index = 0; index < queue.length && waiting.length; index++) {
    const cell = queue[index];
    waiting = waiting.filter((formula) => {
      if (formula.refs && !formula.refs.some((ref) => covers(ref, formula.sheet, cell))) return true;
      formula.untouched = false;
      queue.push(position(formula.sheet, formula.key));
      return false;
    });
  }

  const book: Book = new Map(current.map((sheet) => [sheet.name, new Map<string, SourceCell>(gridCells(sheet).flatMap(({ key, cell }): Array<[string, SourceCell]> => {
    if (!cell.f) { const value = gridValue(cell); return value === undefined ? [] : [[key, { value }]]; }
    return [[key, { formula: { text: cell.f, xml: '', kind: 'normal' } }]];
  }))]));
  for (const formula of formulas) {
    const original = source.get(formula.sheet)?.get(formula.key);
    if (formula.untouched && original?.value !== undefined) book.get(formula.sheet)!.set(formula.key, { value: original.value });
  }
  const evaluator = createEvaluator(book, { truncated });
  return formulas.map(({ sheet, key, cell, untouched }) => ({ sheet, key, cell, untouched, value: untouched ? undefined : evaluator.evaluate(sheet, key) }));
}

/** The edited formulas whose value on screen (the grid's own recalculation) cannot be vouched for. */
export function doubtfulCells(source: Book, baseline: Sheets, current: Sheets): Array<{ sheet: string; key: string }> {
  return formulaStates(source, baseline, current).filter((state) => {
    if (state.untouched) return false;
    if (state.value === undefined) return true;
    const expected = isError(state.value) ? state.value.error : state.value;
    return String(state.cell.v) !== String(expected);
  }).map(({ sheet, key }) => ({ sheet, key }));
}
