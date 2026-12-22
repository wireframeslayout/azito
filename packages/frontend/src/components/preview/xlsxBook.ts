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
}

/** By sheet name, then by `row:column` (both from 0). */
export type Book = Map<string, Map<string, SourceCell>>;

export const cellKey = (row: number, column: number): string => `${row}:${column}`;

export const isError = (value: unknown): value is XlsxError => typeof value === 'object' && value !== null && 'error' in value;
