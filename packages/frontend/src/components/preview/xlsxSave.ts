import JSZip from 'jszip';
import { cellKey, isError, type Book, type CellScalar } from './xlsxBook';
import { formulaStates } from './xlsxChanges';
import type { Sheets } from './xlsxSheets';
import { elements, parseXml, sheetParts, type SheetPart } from './xlsxXml';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

export interface SaveSource {
  /** The bytes the grid was loaded from (or last saved). */
  data: ArrayBuffer;
  book: Book;
  /** The sheets as the grid held them for those bytes. */
  baseline: Sheets;
}

const columnName = (column: number): string => column < 26 ? String.fromCharCode(65 + column) : columnName(Math.floor(column / 26) - 1) + columnName(column % 26);
const address = (key: string): { row: number; column: number; ref: string } => {
  const [row, column] = key.split(':').map(Number);
  return { row, column, ref: `${columnName(column)}${row + 1}` };
};
const columnOf = (ref: string): number => [...(/^[A-Z]+/.exec(ref)?.[0] ?? '')].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/** Finds cells of an exported sheet, adding the ones the exporter left out, in document order. */
function cellFinder(doc: Document) {
  const data = elements(doc, 'sheetData')[0];
  const rows = new Map(elements(data, 'row').map((row) => [Number(row.getAttribute('r')), row]));
  const cells = new Map(elements(data, 'c').map((cell) => [cell.getAttribute('r'), cell]));
  /** The cell only if the sheet has it. */
  const existing = (key: string): Element | undefined => cells.get(address(key).ref);
  const find = (key: string): Element => {
    const { row, column, ref } = address(key);
    const known = cells.get(ref);
    if (known) return known;
    let parent = rows.get(row + 1);
    if (!parent) {
      parent = doc.createElementNS(NS, 'row');
      parent.setAttribute('r', String(row + 1));
      data.insertBefore(parent, elements(data, 'row').find((other) => Number(other.getAttribute('r')) > row + 1) ?? null);
      rows.set(row + 1, parent);
    }
    const cell = doc.createElementNS(NS, 'c');
    cell.setAttribute('r', ref);
    parent.insertBefore(cell, elements(parent, 'c').find((other) => columnOf(other.getAttribute('r')!) > column) ?? null);
    cells.set(ref, cell);
    return cell;
  };
  return { find, existing };
}

/** Replaces the content of a cell with a formula (or none) and a value (or none); the style stays. */
function writeCell(cell: Element, formula: Element | null, value: CellScalar | undefined): void {
  const doc = cell.ownerDocument;
  cell.replaceChildren(...(formula ? [formula] : []));
  cell.removeAttribute('t');
  if (value === undefined) return;
  if (typeof value === 'string') cell.setAttribute('t', 'str');
  else if (typeof value === 'boolean') cell.setAttribute('t', 'b');
  else if (isError(value)) cell.setAttribute('t', 'e');
  const v = doc.createElementNS(NS, 'v');
  v.textContent = isError(value) ? value.error : typeof value === 'boolean' ? String(Number(value)) : String(value);
  cell.appendChild(v);
}

/** The `<f>` to write: the file's own element while the formula is the one it was loaded with. */
function formulaElement(doc: Document, text: string, original: string | undefined): Element {
  // A shared formula is written out per cell: its master may have been edited, which would orphan the followers.
  if (original && !/\bt="shared"/.test(original)) {
    const element = doc.importNode(parseXml(original).documentElement, true);
    element.removeAttribute('xmlns');
    return element;
  }
  const element = doc.createElementNS(NS, 'f');
  element.textContent = text.replace(/^=/, '');
  return element;
}

/** The frozen panes of the original sheet: the exporter writes none. */
function copyPanes(doc: Document, original: Document): void {
  const pane = elements(original, 'pane')[0];
  if (!pane) return;
  let views = elements(doc, 'sheetViews')[0];
  if (!views) {
    views = doc.createElementNS(NS, 'sheetViews');
    const after = Array.from(doc.documentElement.children).find((child) => !['sheetPr', 'dimension'].includes(child.localName));
    doc.documentElement.insertBefore(views, after ?? null);
  }
  let view = elements(views, 'sheetView')[0];
  if (!view) {
    view = doc.createElementNS(NS, 'sheetView');
    view.setAttribute('workbookViewId', '0');
    views.appendChild(view);
  }
  view.insertBefore(doc.importNode(pane, true), view.firstChild);
}

/** What may follow `pageMargins` in a worksheet, in the order the format asks for. */
const AFTER_MARGINS = ['pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'];

/** The page margins of the original sheet: the exporter writes its own. */
function copyMargins(doc: Document, original: Document): void {
  const margins = elements(original, 'pageMargins')[0];
  if (!margins) return;
  elements(doc, 'pageMargins')[0]?.remove();
  const next = Array.from(doc.documentElement.children).find((child) => AFTER_MARGINS.includes(child.localName));
  doc.documentElement.insertBefore(doc.importNode(margins, true), next ?? null);
}

async function restoreSheetStates(zip: JSZip, originals: SheetPart[]): Promise<void> {
  const workbook = parseXml(await zip.file('xl/workbook.xml')!.async('string'));
  for (const sheet of elements(workbook, 'sheet')) {
    const hidden = originals.find((part) => part.name === sheet.getAttribute('name'))?.hidden;
    if (hidden) sheet.setAttribute('state', hidden);
  }
  // Without this, values left out here would be read as they are: ask the application that opens the file.
  if (elements(workbook, 'calcPr').length === 0) workbook.documentElement.appendChild(workbook.createElementNS(NS, 'calcPr'));
  elements(workbook, 'calcPr')[0].setAttribute('fullCalcOnLoad', '1');
  zip.file('xl/workbook.xml', new XMLSerializer().serializeToString(workbook));
}

/**
 * Puts back into the exporter's output what it would change: formulas and computed values the user did not touch are
 * written as the file had them, and an edited formula gets a value only when it can be computed here with certainty.
 */
export async function finishXlsx(exported: ArrayBuffer, source: SaveSource, current: Sheets): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(exported);
  const original = await JSZip.loadAsync(source.data);
  const originals = await sheetParts(original);
  const states = formulaStates(source.book, source.baseline, current);
  for (const part of await sheetParts(zip)) {
    const doc = parseXml(await zip.file(part.path)!.async('string'));
    const { find, existing } = cellFinder(doc);
    const cells = source.book.get(part.name);
    for (const state of states.filter((item) => item.sheet === part.name)) {
      // Its old result no longer holds, and the array formula fills it again when the file is opened.
      if (state.member) {
        const cell = existing(state.key);
        if (cell) writeCell(cell, null, undefined);
        continue;
      }
      const before = cells?.get(state.key);
      const loaded = source.baseline.find((sheet) => sheet.name === part.name)?.celldata?.find((cell) => cellKey(cell.r, cell.c) === state.key)?.v;
      const sameText = loaded?.f === state.cell.f;
      writeCell(find(state.key), formulaElement(doc, state.cell.f!, sameText ? before?.formula?.xml : undefined), state.untouched ? before?.value : state.value);
    }
    restoreErrors(find, part.name, source, current);
    const originalPart = originals.find((item) => item.name === part.name);
    if (originalPart) {
      const before = parseXml(await original.file(originalPart.path)!.async('string'));
      copyPanes(doc, before);
      copyMargins(doc, before);
    }
    zip.file(part.path, new XMLSerializer().serializeToString(doc));
  }
  await restoreSheetStates(zip, originals);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

/** A typed-in error such as `#N/A` comes out of the exporter as text. */
function restoreErrors(find: (key: string) => Element, sheet: string, source: SaveSource, current: Sheets): void {
  for (const { r, c, v } of current.find((item) => item.name === sheet)?.celldata ?? []) {
    const key = cellKey(r, c);
    const before = source.book.get(sheet)?.get(key);
    if (v && !v.f && !before?.formula && isError(before?.value) && v.v === before.value.error) writeCell(find(key), null, before.value);
  }
}
