import type JSZip from 'jszip';
import { elements, parseXml, type SheetPart } from './xlsxXml';

/**
 * What the file holds that saving from the grid drops. Hidden sheets and frozen panes are not listed: they are written
 * back (`xlsxSave.ts`); data validation survives the round trip on its own.
 */
export type XlsxLoss = 'drawings' | 'charts' | 'pivotTables' | 'tables' | 'definedNames' | 'conditionalFormatting' | 'protection' | 'autoFilter' | 'hyperlinks' | 'comments' | 'printSettings';

const PARTS: Array<[XlsxLoss, RegExp]> = [
  ['drawings', /^xl\/drawings\/drawing[^/]*\.xml$/],
  ['charts', /^xl\/charts\//],
  ['pivotTables', /^xl\/pivotTables\//],
  ['tables', /^xl\/tables\//],
  ['comments', /^xl\/(comments[^/]*\.xml$|comments\/|threadedComments\/)/],
];

const ELEMENTS: Array<[XlsxLoss, string[]]> = [
  ['conditionalFormatting', ['conditionalFormatting']],
  ['protection', ['sheetProtection', 'workbookProtection', 'protectedRange']],
  ['autoFilter', ['autoFilter']],
  ['hyperlinks', ['hyperlink']],
  ['printSettings', ['headerFooter', 'printOptions', 'rowBreaks', 'colBreaks']],
];

/** A `pageSetup` that says more than the defaults (which the exporter itself writes). */
function hasPageSetup(doc: Document): boolean {
  const setup = elements(doc, 'pageSetup')[0];
  const fitted = elements(doc, 'pageSetUpPr').some((element) => element.getAttribute('fitToPage') === '1');
  return fitted || Boolean(setup && (setup.getAttribute('paperSize') || setup.getAttribute('orientation') === 'landscape' || (setup.getAttribute('scale') ?? '100') !== '100'));
}

const hasContent = (element: Element): boolean => element.attributes.length > 0 || element.textContent !== '';

export async function xlsxLosses(zip: JSZip, sheets: SheetPart[]): Promise<XlsxLoss[]> {
  const paths = Object.keys(zip.files);
  const found = new Set<XlsxLoss>(PARTS.filter(([, pattern]) => paths.some((path) => pattern.test(path))).map(([loss]) => loss));
  for (const path of ['xl/workbook.xml', ...sheets.map((sheet) => sheet.path)]) {
    const file = zip.file(path);
    if (!file) continue;
    const doc = parseXml(await file.async('string'));
    for (const [loss, names] of ELEMENTS) if (names.some((name) => elements(doc, name).some(hasContent))) found.add(loss);
    if (hasPageSetup(doc)) found.add('printSettings');
    for (const defined of elements(doc, 'definedName')) {
      const name = defined.getAttribute('name') ?? '';
      if (name.startsWith('_xlnm.Print')) found.add('printSettings');
      else if (!name.startsWith('_xlnm.')) found.add('definedNames');
    }
  }
  return [...found];
}
