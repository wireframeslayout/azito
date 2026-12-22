// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { transformFortuneToExcel } from '@corbe30/fortune-excel';
import { beforeAll, describe, expect, it } from 'vitest';
import { prepareXlsx } from './prepareXlsx';
import { loadXlsx, type LoadedXlsx } from './useXlsxSheets';
import { doubtfulCells } from './xlsxChanges';
import { finishXlsx } from './xlsxSave';
import { stripDecoration, type Sheets } from './xlsxSheets';

// jsdom's Blob has no arrayBuffer(), which the importer calls.
Blob.prototype.arrayBuffer ??= function arrayBuffer(this: Blob) {
  return new Promise<ArrayBuffer>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.readAsArrayBuffer(this); });
};

type Parts = Record<string, string>;
const readParts = (file: string): Parts => JSON.parse(fs.readFileSync(path.resolve(__dirname, file), 'utf8')) as Parts;
// Workbooks written by openpyxl: formulas have an empty computed value (`<v/>`).
const estimate = readParts('../../../../../e2e/fixtures/openpyxl-workbook.json');
const cases = readParts('__fixtures__/openpyxl-cases.json');

async function bytesOf(parts: Parts): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, xml] of Object.entries(parts)) zip.file(name, xml);
  return zip.generateAsync({ type: 'uint8array' });
}

const cellAt = (sheets: Sheets, sheet: string, r: number, c: number) => sheets.find((item) => item.name === sheet)?.celldata?.find((cell) => cell.r === r && cell.c === c)?.v;
const at = (sheets: Sheets, sheet: string, ref: string) => cellAt(sheets, sheet, Number(ref.slice(1)) - 1, ref.charCodeAt(0) - 65);

/** Saves the sheets the way the editor does. */
async function save(loaded: LoadedXlsx, sheets: Sheets): Promise<JSZip> {
  const all = sheets.map((sheet) => {
    const data: unknown[][] = Array.from({ length: 30 }, () => Array<unknown>(26).fill(null));
    for (const { r, c, v } of sheet.celldata ?? []) data[r][c] = v && stripDecoration(v);
    return { ...sheet, data };
  });
  const ref = { current: { getAllSheets: () => all, getSheet: () => all[0] } };
  const exported = await (await transformFortuneToExcel(ref as never, undefined, false)).arrayBuffer();
  return JSZip.loadAsync(await finishXlsx(exported, loaded.source, sheets));
}

const xmlOf = (zip: JSZip, name: string) => zip.file(name)!.async('string');
/** `[formula, type, value]` of a cell of an exported or original sheet. */
function cellOf(xml: string, ref: string): [string | null, string | null, string | null] {
  const cell = Array.from(new DOMParser().parseFromString(xml, 'application/xml').getElementsByTagName('c')).find((item) => item.getAttribute('r') === ref);
  if (!cell) return [null, null, null];
  const text = (tag: string) => { const element = cell.getElementsByTagName(tag)[0]; return element ? element.textContent : null; };
  const value = text('v');
  return [text('f'), value === null || value === '' ? null : cell.getAttribute('t'), value === '' && cell.getAttribute('t') !== 'str' ? null : value];
}

const edit = (sheets: Sheets, sheet: string, r: number, c: number, v: unknown): Sheets => sheets.map((item) => item.name !== sheet ? item
  : { ...item, celldata: [...(item.celldata ?? []).filter((cell) => cell.r !== r || cell.c !== c), { r, c, v: v as never }] });

describe('openpyxl estimate', () => {
  let loaded: LoadedXlsx;
  beforeAll(async () => { loaded = await loadXlsx(await bytesOf(estimate)); });

  it('draws numbers, booleans and computed formulas, numbers to the right without saving the alignment', () => {
    const sheets = loaded.source.baseline;
    expect(at(sheets, '見積書', 'C2')).toMatchObject({ v: 480000, m: '480,000', ht: 2 });
    expect(at(sheets, '見積書', 'C6')).toMatchObject({ v: true, m: 'TRUE', ht: 0 });
    expect(at(sheets, '見積書', 'D4')).toMatchObject({ v: 900000, m: '900,000' });
    expect(at(sheets, '見積書', 'D5')).toMatchObject({ m: '990,000' });
    expect(at(sheets, '見積書', 'D6')).toMatchObject({ v: '1000円' });
    expect(at(sheets, '見積書', 'D7')).toMatchObject({ v: '', m: '=NOSUCHFUNCTION(B2)', fc: '#6b7280' });
    expect(stripDecoration(at(sheets, '見積書', 'D7')!)).not.toHaveProperty('fc');
    expect(stripDecoration(at(sheets, '見積書', 'C2')!)).not.toHaveProperty('ht');
  });

  it('writes untouched formulas as they were, and new values only for those an edit affects', async () => {
    const sheets = edit(loaded.source.baseline, '見積書', 1, 1, { v: 3, m: '3', ct: { fa: 'General', t: 'n' } });
    const xml = await xmlOf(await save(loaded, sheets), 'xl/worksheets/sheet1.xml');
    expect(cellOf(xml, 'B2')).toEqual([null, null, '3']);
    expect(cellOf(xml, 'D2')).toEqual(['B2*C2', null, '1440000']);
    expect(cellOf(xml, 'D4')).toEqual(['SUM(D2:D3)', null, '1860000']);
    // Not affected: still without a computed value.
    expect(cellOf(xml, 'D3')).toEqual(['B3*C3', null, null]);
    expect(cellOf(xml, 'D6')).toEqual(['条件!A1&"円"', null, null]);
    expect(cellOf(xml, 'D7')).toEqual(['NOSUCHFUNCTION(B2)', null, null]);
  });
});

describe('openpyxl cases', () => {
  let loaded: LoadedXlsx;
  let saved: JSZip;
  beforeAll(async () => {
    loaded = await loadXlsx(await bytesOf(cases));
    saved = await save(loaded, loaded.source.baseline);
  });

  it('computes like Excel, or leaves the formula uncomputed', () => {
    const shown = (ref: string) => at(loaded.source.baseline, '明細', ref)?.m;
    expect(shown('A1')).toBe('2026/12/23');
    expect(shown('A2')).toBe('9:30');
    expect(shown('A3')).toBe('0:00:00');
    expect(shown('A4')).toBe('11:59 PM');
    expect(shown('G5')).toBe('1264.5');
    expect(shown('C4')).toBe('0');
    expect(shown('D1')).toBe('blank');
    expect(shown('D2')).toBe('4');
    expect(shown('D3')).toBe('TRUE');
    expect(shown('D4')).toBe('#DIV/0!');
    expect(shown('D5')).toBe(' 条件!A1');
    expect(shown('D6')).toBe('2000');
    expect(shown('D7')).toBe('1000円');
    // Unsupported function, defined name, and what follows from them.
    for (const [ref, formula] of [['D8', '=VLOOKUP(10,B2:B3,1,FALSE)'], ['D9', '=税率*100'], ['D10', '=NA()'], ['D11', '=IFERROR(D10,"err")'], ['D12', '=IF(D10=1,2,3)']]) expect(shown(ref)).toBe(formula);
  });

  it('saves every formula text as it was, with no value the file did not have', async () => {
    const before = cases['xl/worksheets/sheet1.xml'];
    const after = await xmlOf(saved, 'xl/worksheets/sheet1.xml');
    for (const ref of ['G5', 'C4', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9', 'D10', 'D11', 'D12', 'D13']) expect([ref, ...cellOf(after, ref)]).toEqual([ref, ...cellOf(before, ref)]);
    for (const ref of ['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3']) expect(Number(cellOf(after, ref)[2])).toBeCloseTo(Number(cellOf(before, ref)[2]), 8);
    expect(cellOf(after, 'E3')).toEqual([null, 'e', '#N/A']);
    expect(await xmlOf(saved, 'xl/workbook.xml')).toContain('fullCalcOnLoad="1"');
  });

  it('keeps merges, hidden sheets, frozen panes, text that looks like a number and sheet names', async () => {
    const again = await prepareXlsx((await saved.generateAsync({ type: 'arraybuffer' })));
    expect([...again.book.keys()]).toEqual(['明細', '条件', '控え']);
    expect(again.book.get('明細')!.get('0:2')!.value).toBe('00123');
    const sheet = await xmlOf(saved, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('<mergeCell ref="E1:F1"');
    expect(sheet).toMatch(/<pane [^>]*topLeftCell="B2"/);
    expect(await xmlOf(saved, 'xl/workbook.xml')).toMatch(/name="控え"[^>]*state="hidden"|state="hidden"[^>]*name="控え"/);
    // The saved file does not look like it has something to lose.
    expect(again.losses).toEqual([]);
  });

  it('trusts only its own result for formulas an edit affects', () => {
    const sheets = edit(loaded.source.baseline, '明細', 1, 1, { v: 11, m: '11', ct: { fa: 'General', t: 'n' } });
    const doubtful = doubtfulCells(loaded.source.book, loaded.source.baseline, sheets).map((cell) => cell.key);
    // G5 = SUM(B:B) still shows the old total here; D8 cannot be computed; D9 reads a name.
    expect(doubtful).toEqual(expect.arrayContaining(['4:6', '7:3', '8:3']));
  });
});

it('keeps computed values of the file, an empty string included', async () => {
  const sheet = cases['xl/worksheets/sheet1.xml']
    .replace(/<c r="D8"[^>]*>.*?<\/c>/, '<c r="D8" t="str"><f>IF(Z1="","",Z1*2)</f><v></v></c>')
    .replace(/<c r="D9"[^>]*>.*?<\/c>/, '<c r="D9"><f>IFERROR(VLOOKUP(1,E1:F2,2,FALSE),"x")</f><v>77</v></c>')
    .replace(/<c r="D10"[^>]*>.*?<\/c>/, '<c r="D10" t="e"><f>NA()</f><v>#N/A</v></c>');
  const loaded = await loadXlsx(await bytesOf({ ...cases, 'xl/worksheets/sheet1.xml': sheet }));
  expect(at(loaded.source.baseline, '明細', 'D8')).toMatchObject({ v: '', m: '' });
  expect(at(loaded.source.baseline, '明細', 'D9')).toMatchObject({ v: 77 });
  // Computed from a cached error, as Excel does.
  expect(at(loaded.source.baseline, '明細', 'D11')).toMatchObject({ v: 'err' });
  const xml = await xmlOf(await save(loaded, loaded.source.baseline), 'xl/worksheets/sheet1.xml');
  expect(cellOf(xml, 'D8')).toEqual(['IF(Z1="","",Z1*2)', null, '']);
  expect(xml).toMatch(/<c r="D8"[^>]*t="str"><f>[^<]*<\/f><v(\/>|><\/v>)<\/c>/);
  expect(cellOf(xml, 'D9')).toEqual(['IFERROR(VLOOKUP(1,E1:F2,2,FALSE),"x")', null, '77']);
  expect(cellOf(xml, 'D10')).toEqual(['NA()', 'e', '#N/A']);
});

it('names exactly what saving would lose', async () => {
  const features = await prepareXlsx((await bytesOf(readParts('__fixtures__/openpyxl-features.json'))).slice().buffer as ArrayBuffer);
  expect(features.losses.sort()).toEqual(['autoFilter', 'comments', 'conditionalFormatting', 'definedNames', 'hyperlinks', 'printSettings', 'protection']);
  expect((await loadXlsx(await bytesOf(estimate))).losses).toEqual([]);
  expect((await loadXlsx(await bytesOf(cases))).losses).toEqual([]);
});
