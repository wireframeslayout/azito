import { cellKey, isError, type Book, type CellScalar, type SourceCell } from './xlsxBook';
import { createEvaluator } from './xlsxEvaluate';
import { affectedFormulas } from './xlsxDependents';
import { references } from './xlsxFormula';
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

/** What the user can change of a cell; a formula's value follows from other cells, so it does not count. `1` and `"1"` differ. */
const signature = (cell: Cell | undefined): string => !cell ? '' : cell.f ? `=${cell.f}` : JSON.stringify(gridValue(cell)) ?? '';

export interface FormulaState {
  sheet: string;
  key: string;
  cell: Cell;
  /** The formula and everything it reads are as they were: the file's own `<f>` and value stand. */
  untouched: boolean;
  /** Filled by the array formula of another cell; it holds no formula itself. */
  member: boolean;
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

/** The members of the array formulas that still stand as they were loaded, by `sheet!key` of the cell holding the formula. */
function standingArrays(source: Book, baseline: Sheets, current: Sheets, changed: Set<string>): Map<string, string[]> {
  const arrays = new Map<string, string[]>();
  const broken = new Set<string>();
  const present = new Set(current.map((sheet) => sheet.name).filter((name) => baseline.some((sheet) => sheet.name === name)));
  for (const [sheet, cells] of source) {
    if (!present.has(sheet)) continue;
    for (const [key, { member }] of cells) {
      if (member === undefined) continue;
      const master = `${sheet}!${member}`;
      // A cell typed into the array, or an array formula replaced: what is on screen are plain values now.
      if (changed.has(master) || changed.has(`${sheet}!${key}`)) broken.add(master);
      const members = arrays.get(master);
      if (members) members.push(key); else arrays.set(master, [key]);
    }
  }
  for (const master of broken) arrays.delete(master);
  return arrays;
}

/**
 * Where every formula of the current sheets stands against what was loaded: left alone, or affected by an edit (then
 * only a value this can compute itself is trusted, never the grid's own recalculation).
 */
export function formulaStates(source: Book, baseline: Sheets, current: Sheets, truncated = false): FormulaState[] {
  const changed = changedCells(baseline, current);
  const changedNames = new Set(changed.map((entry) => `${entry.sheet}!${entry.key}`));
  const arrays = standingArrays(source, baseline, current, changedNames);
  const cells = new Map(current.map((sheet) => [sheet.name, new Map(gridCells(sheet).map(({ key, cell }) => [key, cell]))]));
  const formulas = current.flatMap((sheet) => [...cells.get(sheet.name)!].filter(([, cell]) => cell.f).map(([key, cell]) => ({
    sheet: sheet.name, key, refs: references(cell.f!),
  })));
  const affected = affectedFormulas(formulas, changed, (sheet, key) => arrays.get(`${sheet}!${key}`) ?? []);

  const states: FormulaState[] = formulas.map(({ sheet, key }) => ({ sheet, key, cell: cells.get(sheet)!.get(key)!, untouched: !affected.has(`${sheet}!${key}`), member: false }));
  const book: Book = new Map([...cells].map(([sheet, entries]) => [sheet, new Map([...entries].flatMap(([key, cell]): Array<[string, SourceCell]> => {
    const value = gridValue(cell);
    return cell.f || value === undefined ? [] : [[key, { value }]];
  }))]));
  for (const { sheet, key, cell, untouched } of [...states]) {
    const original = source.get(sheet)?.get(key);
    const members = arrays.get(`${sheet}!${key}`);
    const kind = original?.formula?.kind === 'array' && !changedNames.has(`${sheet}!${key}`) ? 'array' as const : 'normal' as const;
    book.get(sheet)!.set(key, untouched && original?.value !== undefined ? { value: original.value } : { formula: { text: cell.f!, xml: '', kind } });
    for (const member of members ?? []) {
      const known = untouched ? source.get(sheet)!.get(member)!.value : undefined;
      book.get(sheet)!.set(member, known === undefined ? { member: key } : { value: known });
      if (!untouched) states.push({ sheet, key: member, cell: cells.get(sheet)!.get(member) ?? {}, untouched, member: true });
    }
  }
  const evaluator = createEvaluator(book, { truncated });
  return states.map((state) => state.untouched ? state : { ...state, value: evaluator.evaluate(state.sheet, state.key) });
}

/** The grid computes with doubles as this does: only the last bit may differ, never a digit that shows. */
const isSameValue = (shown: unknown, expected: CellScalar): boolean => typeof expected === 'number'
  ? shown !== '' && shown !== null && Math.abs(Number(shown) - expected) <= 2 * Number.EPSILON * Math.abs(expected)
  : String(shown) === String(isError(expected) ? expected.error : expected);

/** The edited formulas whose value on screen (the grid's own recalculation) cannot be vouched for. */
export function doubtfulCells(source: Book, baseline: Sheets, current: Sheets): Array<{ sheet: string; key: string }> {
  return formulaStates(source, baseline, current)
    .filter((state) => !state.untouched && (state.value === undefined || !isSameValue(state.cell.v, state.value)))
    .map(({ sheet, key }) => ({ sheet, key }));
}
