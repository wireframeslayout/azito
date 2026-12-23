/** The cells of a workbook as the file (or the grid) holds them: the only source of the values formulas are computed from. */
export interface XlsxError { error: string }
export type CellScalar = number | boolean | string | XlsxError;

export interface SourceCell {
  /** `undefined`: a formula the file holds no computed value for. An empty string is a computed value. */
  value?: CellScalar;
  formula?: {
    /** As written in the file; empty for a follower of a shared formula. */
    text: string;
    /** The whole `<f>` element, to be written back untouched. */
    xml: string;
    kind: 'normal' | 'shared' | 'array';
  };
  /** The key of the cell whose array formula fills this one. Without a `value`, the file holds none for it. */
  member?: string;
}

/** By sheet name, then by `row:column` (both from 0). */
export type Book = Map<string, Map<string, SourceCell>>;

export const cellKey = (row: number, column: number): string => `${row}:${column}`;

/** Finds the sheet a formula names: Excel ignores the case (`sheet1!A1` reads `Sheet1`). */
export function sheetResolver(names: Iterable<string>): (written: string) => string | undefined {
  const known = new Map([...names].map((name) => [name.toLowerCase(), name]));
  return (written) => known.get(written.toLowerCase());
}

export const isError = (value: unknown): value is XlsxError => typeof value === 'object' && value !== null && 'error' in value;
