import { inspectOfficeZip } from './officeZip';
import { cellKey, type Book, type SourceCell } from './xlsxBook';
import { parseArea } from './xlsxFormula';
import { xlsxLosses, type XlsxLoss } from './xlsxLosses';
import { elements, parseXml, sheetParts, stringText } from './xlsxXml';

export const MAX_SHEET_ROWS = 5000;
export const MAX_SHEET_COLUMNS = 100;

export interface PreparedXlsx { data: ArrayBuffer; truncated: boolean; losses: XlsxLoss[]; book: Book }

function columnNumber(reference: string): number {
  const letters = /^[A-Za-z]+/.exec(reference)?.[0];
  if (!letters) return 0;
  return [...letters.toUpperCase()].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0);
}

function sourceCell(cell: Element, shared: string[]): SourceCell | null {
  const type = cell.getAttribute('t');
  const v = elements(cell, 'v')[0];
  const f = elements(cell, 'f')[0];
  const raw = v?.textContent ?? '';
  const formula = f && {
    text: f.textContent ?? '',
    xml: new XMLSerializer().serializeToString(f),
    kind: f.getAttribute('t') === 'shared' ? 'shared' as const : ['array', 'dataTable'].includes(f.getAttribute('t') ?? '') ? 'array' as const : 'normal' as const,
  };
  let value: SourceCell['value'];
  if (type === 'inlineStr') value = stringText(cell);
  // A formula whose result is the empty string is stored as `t="str"` with an empty `<v>`: that is a computed value.
  else if (type === 'str') value = v ? raw : undefined;
  else if (raw !== '') {
    if (type === 's') value = shared[Number(raw)];
    else if (type === 'e') value = { error: raw };
    else if (type === 'b') value = Number(raw) !== 0;
    else if (Number.isFinite(Number(raw))) value = Number(raw);
    else value = raw;
  }
  return value === undefined && !formula ? null : { value, formula };
}

function checkDrawing(doc: Document): void {
  for (const name of ['row', 'col']) for (const coordinate of elements(doc, name)) {
    const value = Number(coordinate.textContent);
    if (!Number.isSafeInteger(value) || value < 0 || value >= (name === 'row' ? MAX_SHEET_ROWS : MAX_SHEET_COLUMNS)) throw new Error('Drawing exceeds the preview limit');
  }
}

/** Removes what lies beyond the grid's limits; reports whether anything was removed. */
function limitColumns(doc: Document): boolean {
  let truncated = false;
  for (const col of elements(doc, 'col')) {
    const min = Number(col.getAttribute('min'));
    const max = Number(col.getAttribute('max'));
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min) throw new Error('Invalid worksheet columns');
    if (min > MAX_SHEET_COLUMNS) { col.remove(); truncated = true; }
    else if (max > MAX_SHEET_COLUMNS) { col.setAttribute('max', String(MAX_SHEET_COLUMNS)); truncated = true; }
  }
  return truncated;
}

/** Ties the cells an array formula (or a data table) fills to the cell that holds it. */
function markMembers(cells: Map<string, SourceCell>): void {
  for (const [key, { formula }] of [...cells]) {
    if (formula?.kind !== 'array') continue;
    const area = parseArea(/\bref="([^"]+)"/.exec(formula.xml)?.[1] ?? '');
    if (!area) continue;
    for (let row = area.top; row <= Math.min(area.bottom, MAX_SHEET_ROWS - 1); row++) {
      for (let column = area.left; column <= Math.min(area.right, MAX_SHEET_COLUMNS - 1); column++) {
        const member = cellKey(row, column);
        if (member !== key && !cells.get(member)?.formula) cells.set(member, { ...cells.get(member), member: key });
      }
    }
  }
}

function readCells(doc: Document, shared: string[]): { cells: Map<string, SourceCell>; truncated: boolean } {
  const cells = new Map<string, SourceCell>();
  let truncated = limitColumns(doc);
  for (const row of elements(doc, 'row')) {
    const index = Number(row.getAttribute('r'));
    if (!Number.isSafeInteger(index) || index < 1) throw new Error('Invalid worksheet row');
    if (index > MAX_SHEET_ROWS) { row.remove(); truncated = true; continue; }
    for (const cell of elements(row, 'c')) {
      const reference = cell.getAttribute('r') || '';
      const column = columnNumber(reference);
      const cellRow = Number(/\d+$/.exec(reference)?.[0]);
      if (!column || !Number.isSafeInteger(cellRow) || cellRow < 1 || cellRow !== index) throw new Error('Invalid worksheet cell');
      if (column > MAX_SHEET_COLUMNS) { cell.remove(); truncated = true; continue; }
      const source = sourceCell(cell, shared);
      if (source) cells.set(cellKey(index - 1, column - 1), source);
    }
  }
  markMembers(cells);
  return { cells, truncated };
}

export async function prepareXlsx(data: ArrayBuffer): Promise<PreparedXlsx> {
  const zip = await inspectOfficeZip(data);
  const sheets = await sheetParts(zip);
  for (const path of Object.keys(zip.files).filter((name) => /^xl\/drawings\/[^/]+\.xml$/.test(name))) {
    checkDrawing(parseXml(await zip.file(path)!.async('string')));
  }
  const sharedFile = zip.file('xl/sharedStrings.xml');
  const shared = sharedFile ? elements(parseXml(await sharedFile.async('string')), 'si').map(stringText) : [];
  const losses = await xlsxLosses(zip, sheets);
  const book: Book = new Map();
  let truncated = false;
  for (const sheet of sheets) {
    const file = zip.file(sheet.path);
    if (!file) continue;
    const doc = parseXml(await file.async('string'));
    const read = readCells(doc, shared);
    book.set(sheet.name, read.cells);
    if (read.truncated) { truncated = true; zip.file(sheet.path, new XMLSerializer().serializeToString(doc)); }
  }
  return { data: truncated ? await zip.generateAsync({ type: 'arraybuffer' }) : data, truncated, losses, book };
}
