import { update as formatValue } from '@fortune-sheet/core';
import { Parser } from '@fortune-sheet/formula-parser';
import type { ComponentProps } from 'react';
import type { Workbook } from '@fortune-sheet/react';

export type Sheets = ComponentProps<typeof Workbook>['data'];
type Sheet = Sheets[number];
type Cell = NonNullable<NonNullable<Sheet['celldata']>[number]['v']>;
/** Numbers and booleans read from the file, by sheet name and `row:column`. */
export type XlsxValues = Record<string, Record<string, number | boolean>>;

const MAX_PASSES = 50;
const UNSUPPORTED = new Set(['#ERROR!', '#NAME?']);

function display(format: string, value: number | boolean): string {
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  try { return String(formatValue(format, value)); } catch { return String(value); }
}

/** A cell holding a number or boolean: fortune-sheet draws only the text in `m`, so a number without it looks empty. */
function scalarCell(cell: Cell, value: number | boolean): Cell {
  const format = cell.ct?.fa || 'General';
  return { ...cell, v: value, m: display(format, value), ct: { ...cell.ct, fa: format, t: typeof value === 'boolean' ? 'b' : 'n' } };
}

/**
 * A styled inline string is imported as `inlineStr` without the runs that type implies, and the exporter then throws
 * on it: such a cell is ordinary text.
 */
function textCell(cell: Cell): Cell {
  return cell.ct?.t === 'inlineStr' && !cell.ct.s ? { ...cell, m: String(cell.v ?? ''), ct: { ...cell.ct, t: 'g' } } : cell;
}

/**
 * The grid's formula engine reads an unquoted sheet name only when it is ASCII (`条件!A1` fails, also when it
 * recalculates after an edit). Quoting the name is the same formula to Excel.
 */
function quoteSheetNames(cell: Cell, names: string[]): Cell {
  if (!cell.f) return cell;
  const formula = names.reduce((text, name) => text.replace(new RegExp(`(?<=[=(,+\\-*/&<>^ :])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}!`, 'g'), `'${name}'!`), cell.f);
  return formula === cell.f ? cell : { ...cell, f: formula };
}

const isMissing = (cell: Cell): boolean => Boolean(cell.f) && (cell.v === undefined || cell.v === null || cell.v === '');

class PendingReference extends Error {}

/** Evaluates the formulas the file has no computed value for (openpyxl writes none). Anything it cannot compute stays in `pending`. */
function computeMissing(grids: Map<string, Map<string, Cell>>, pending: Map<string, { sheet: string; key: string }>): void {
  let waiting = false;
  const valueAt = (sheet: string, row: number, column: number): unknown => {
    const key = `${row}:${column}`;
    if (pending.has(`${sheet}!${key}`)) waiting = true;
    const value = grids.get(sheet)?.get(key)?.v;
    return value === undefined || value === '' ? null : value;
  };
  const evaluate = (sheet: string, formula: string): { error: string | null; result: unknown } => {
    const parser = new Parser();
    const sheetOf = (name: string | undefined): string => {
      if (name === undefined || name === null) return sheet;
      if (!grids.has(name)) throw new PendingReference();
      return name;
    };
    parser.on('callCellValue', (cell: CellCoordinate, _options: unknown, done: (value: unknown) => void) => {
      done(valueAt(sheetOf(cell.sheetName), cell.row.index, cell.column.index));
    });
    parser.on('callRangeValue', (start: CellCoordinate, end: CellCoordinate, _options: unknown, done: (value: unknown) => void) => {
      const name = sheetOf(start.sheetName);
      const rows: unknown[][] = [];
      for (let row = start.row.index; row <= end.row.index; row++) {
        const values: unknown[] = [];
        for (let column = start.column.index; column <= end.column.index; column++) values.push(valueAt(name, row, column));
        rows.push(values);
      }
      done(rows);
    });
    return parser.parse(formula.replace(/^=/, ''));
  };

  for (let pass = 0; pass < MAX_PASSES && pending.size; pass++) {
    let progressed = false;
    for (const [id, { sheet, key }] of pending) {
      const cell = grids.get(sheet)!.get(key)!;
      waiting = false;
      const { error, result } = evaluate(sheet, cell.f!);
      if (waiting || (error && UNSUPPORTED.has(error))) continue;
      const format = cell.ct?.fa || 'General';
      if (error) grids.get(sheet)!.set(key, { ...cell, v: error, m: error, ct: { fa: format, t: 'e' } });
      else if ((typeof result === 'number' && Number.isFinite(result)) || typeof result === 'boolean') grids.get(sheet)!.set(key, scalarCell(cell, result));
      else if (typeof result === 'string') grids.get(sheet)!.set(key, { ...cell, v: result, m: result, ct: { fa: format, t: 'g' } });
      else continue;
      pending.delete(id);
      progressed = true;
    }
    if (!progressed) return;
  }
}

interface CellCoordinate { sheetName?: string; row: { index: number }; column: { index: number } }

/**
 * Gives every number, boolean and formula cell of the imported sheets a value to draw. A formula that cannot be computed
 * shows its own text; its value is an empty string so that saving still writes the formula (the exporter drops a cell
 * without a value).
 */
export function toDisplaySheets(sheets: Sheets, values: XlsxValues): { sheets: Sheets; uncomputed: boolean } {
  const grids = new Map<string, Map<string, Cell>>();
  const pending = new Map<string, { sheet: string; key: string }>();
  // Longest first, so that a name ending in another one is taken whole.
  const unsupported = sheets.map((sheet) => sheet.name).filter((name) => !/^\w+$/.test(name)).sort((a, b) => b.length - a.length);
  for (const sheet of sheets) {
    const grid = new Map<string, Cell>();
    grids.set(sheet.name, grid);
    for (const { r, c, v } of sheet.celldata ?? []) {
      if (!v) continue;
      const cell = quoteSheetNames(v, unsupported);
      const key = `${r}:${c}`;
      const original = values[sheet.name]?.[key];
      grid.set(key, original !== undefined ? scalarCell(cell, original) : textCell(cell));
      if (original === undefined && isMissing(cell)) pending.set(`${sheet.name}!${key}`, { sheet: sheet.name, key });
    }
  }
  computeMissing(grids, pending);
  for (const { sheet, key } of pending.values()) {
    const cell = grids.get(sheet)!.get(key)!;
    grids.get(sheet)!.set(key, { ...cell, v: '', m: cell.f, ct: { fa: cell.ct?.fa || 'General', t: 'g' } });
  }
  return {
    uncomputed: pending.size > 0,
    sheets: sheets.map((sheet) => ({ ...sheet, celldata: sheet.celldata?.map((entry) => entry.v ? { ...entry, v: grids.get(sheet.name)!.get(`${entry.r}:${entry.c}`)! } : entry) })),
  };
}

/** The workbook's current sheets in the form `<Workbook data>` takes. */
export function toCelldata(sheets: Sheets): Sheets {
  return sheets.map((sheet) => ({ ...sheet, celldata: sheet.data?.flatMap((row, r) => row.flatMap((cell, c) => cell ? [{ r, c, v: cell }] : [])) ?? sheet.celldata }));
}
