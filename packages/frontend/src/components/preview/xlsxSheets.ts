import { update as formatValue } from '@fortune-sheet/core';
import type { ComponentProps } from 'react';
import type { Workbook } from '@fortune-sheet/react';
import { cellKey, isError, type Book, type CellScalar, type SourceCell } from './xlsxBook';
import { createEvaluator } from './xlsxEvaluate';

export type Sheets = ComponentProps<typeof Workbook>['data'];
type Sheet = Sheets[number];
type Cell = NonNullable<NonNullable<Sheet['celldata']>[number]['v']>;

/** A look given only on screen (alignment, the faded formula): `added` remembers it so saving leaves it out. */
type Decorated = Cell & { added?: { ht?: number; fc?: string } };

/** Grey on the white paper (4.8:1): a formula whose value is not known. */
const UNKNOWN_COLOR = '#6b7280';
const CENTER = 0;
const RIGHT = 2;
const ELAPSED_FORMAT = /\[(h+|m+|s+)\]/i;
const UNITS_PER_DAY: Record<string, number> = { h: 24, m: 1440, s: 86400 };

/** A format showing a point in time; letters that are text, a colour or a locale do not count. */
const isTimeFormat = (format: string): boolean => /[hmsyd]/i.test(format.replace(/"[^"]*"|\[[^\]]*\]|[\\_*].|General/gi, ''));

/** An elapsed time under a day (`[h]:mm`), which the formatter leaves empty: formatted a day later, and that day taken off. */
function displayElapsed(format: string, value: number): string {
  const unit = /^\[(h+|m+|s+)\]/i.exec(format)?.[1];
  if (!unit) return String(value);
  return String(formatValue(format, value + 1)).replace(/^\d+/, (lead) => String(Number(lead) - UNITS_PER_DAY[unit[0].toLowerCase()]).padStart(unit.length, '0'));
}

function display(format: string, value: number): string {
  try {
    const underADay = value >= 0 && value < 1;
    if (underADay && ELAPSED_FORMAT.test(format)) return displayElapsed(format, value);
    // The formatter has no date below day 1: a time of day alone would read `#####`.
    const text = String(formatValue(format, underADay && isTimeFormat(format) ? value + 1 : value));
    return /^#+$/.test(text) ? String(value) : text;
  } catch { return String(value); }
}

export function stripDecoration(cell: Cell): Cell {
  const { added, ...rest } = cell as Decorated;
  if (!added) return cell;
  const plain = rest as Cell;
  if (added.ht !== undefined && plain.ht === added.ht) delete plain.ht;
  if (added.fc !== undefined && plain.fc === added.fc) delete plain.fc;
  return plain;
}

/** Roughly how wide the grid draws a text (10pt: 7px for a Latin character, 13px for a wide one). */
function fits(text: string, cell: Cell, width: number): boolean {
  const pixels = [...text].reduce((sum, char) => sum + (char.charCodeAt(0) < 0x2e80 ? 7 : 13), 0);
  return pixels * ((Number(cell.fs) || 10) / 10) <= width - 4;
}

/** The cell showing a value. fortune-sheet draws only the text in `m`, so a number without it looks empty. */
function showValue(cell: Cell, value: CellScalar, width: number): Cell {
  const fa = cell.ct?.fa || 'General';
  const align = (ht: number): Partial<Decorated> => cell.ht === undefined ? { ht, added: { ht } } : {};
  if (typeof value === 'number') {
    const m = display(fa, value);
    // A number cut off on the left would read as another number: one too wide for its column stays as it was.
    return { ...cell, ...(fits(m, cell, width) && align(RIGHT)), v: value, m, ct: { ...cell.ct, fa, t: 'n' } };
  }
  if (typeof value === 'boolean') return { ...cell, ...align(CENTER), v: value, m: value ? 'TRUE' : 'FALSE', ct: { ...cell.ct, fa, t: 'b' } };
  if (isError(value)) return { ...cell, ...align(CENTER), v: value.error, m: value.error, ct: { fa, t: 'e' } };
  // Rich text is drawn from its runs; a styled inline string imported without them would make the exporter throw.
  if (cell.ct?.t === 'inlineStr' && cell.ct.s) return cell;
  return { ...cell, v: value, m: value, ct: { ...cell.ct, fa, t: 'g' } };
}

/** A formula without a known value shows its own text, faded. */
function showUnknown(cell: Cell): Cell {
  const fc = cell.fc ?? UNKNOWN_COLOR;
  const added: Decorated['added'] = cell.fc === undefined ? { fc } : undefined;
  return { ...cell, fc, v: '', m: cell.f, ct: { fa: cell.ct?.fa || 'General', t: 'g' }, ...(added && { added }) } as Cell;
}

/**
 * Gives the imported (or edited) sheets the values to draw: the file's computed values first, then, only for formulas
 * without one, what can be computed here. Formula texts are never rewritten.
 */
export function toDisplaySheets(sheets: Sheets, book: Book, truncated = false): Sheets {
  const evaluator = createEvaluator(book, { truncated });
  return sheets.map((sheet) => ({
    ...sheet,
    celldata: sheet.celldata?.map((entry) => {
      if (!entry.v) return entry;
      const cell = stripDecoration(entry.v);
      const key = cellKey(entry.r, entry.c);
      const source: SourceCell | undefined = book.get(sheet.name)?.get(key);
      // The place of an array formula's result the file holds no value for stays empty.
      if (!source || (source.value === undefined && !cell.f)) return { ...entry, v: cell };
      const value = source.value ?? evaluator.evaluate(sheet.name, key);
      return { ...entry, v: value === undefined ? showUnknown(cell) : showValue(cell, value, Number(sheet.config?.columnlen?.[entry.c] ?? sheet.defaultColWidth ?? 73)) };
    }),
  }));
}

/** The workbook's current sheets in the form `<Workbook data>` takes. */
export function toCelldata(sheets: Sheets): Sheets {
  return sheets.map((sheet) => ({ ...sheet, celldata: sheet.data?.flatMap((row, r) => row.flatMap((cell, c) => cell ? [{ r, c, v: cell }] : [])) ?? sheet.celldata }));
}
