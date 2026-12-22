import type JSZip from 'jszip';

export function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Invalid workbook XML');
  return doc;
}

export const elements = (parent: Document | Element, name: string): Element[] => Array.from(parent.getElementsByTagNameNS('*', name));

export interface SheetPart { name: string; path: string; hidden: string | null }

/** The sheets of the workbook in their order, with the part each one is stored in. */
export async function sheetParts(zip: JSZip): Promise<SheetPart[]> {
  const workbook = zip.file('xl/workbook.xml');
  const relationships = zip.file('xl/_rels/workbook.xml.rels');
  if (!workbook || !relationships) throw new Error('Invalid workbook');
  const targets = new Map(elements(parseXml(await relationships.async('string')), 'Relationship').map((rel) => [rel.getAttribute('Id'), rel.getAttribute('Target')]));
  return elements(parseXml(await workbook.async('string')), 'sheet').map((sheet) => {
    const name = sheet.getAttribute('name');
    const target = targets.get(sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'));
    if (!name || !target || !/^(?:\/xl\/|xl\/|)worksheets\/[^/]+\.xml$/.test(target)) throw new Error('Invalid worksheet relationship');
    return { name, path: `xl/${target.replace(/^\/?xl\//, '')}`, hidden: sheet.getAttribute('state') };
  });
}

/** The text of a shared or inline string; the phonetic readings (`rPh`) are not part of it. */
export const stringText = (item: Element): string => elements(item, 't').filter((t) => t.parentElement?.localName !== 'rPh').map((t) => t.textContent ?? '').join('');
