import type { CsvDocument } from './csvCodec';

export const MAX_ROWS = 5000;
export const MAX_COLUMNS = 100;

export const columnCount = (table: CsvDocument): number => Math.max(1, ...table.rows.map((row) => row.length));

export function setCell(table: CsvDocument, row: number, column: number, value: string): CsvDocument {
  const rows = table.rows.map((cells, i) => i === row ? Array.from({ length: Math.max(cells.length, column + 1) }, (_, j) => j === column ? value : cells[j] || '') : cells);
  return { ...table, rows };
}

export function addRow(table: CsvDocument): CsvDocument {
  return { ...table, rows: [...table.rows, Array<string>(columnCount(table)).fill('')] };
}

export function addColumn(table: CsvDocument): CsvDocument {
  const columns = columnCount(table);
  return { ...table, rows: table.rows.map((row) => [...Array.from({ length: columns }, (_, i) => row[i] || ''), '']) };
}

export function deleteRow(table: CsvDocument, row: number): CsvDocument {
  return { ...table, rows: table.rows.filter((_, index) => index !== row) };
}

export function deleteColumn(table: CsvDocument, column: number): CsvDocument {
  return { ...table, rows: table.rows.map((row) => row.filter((_, index) => index !== column)) };
}
