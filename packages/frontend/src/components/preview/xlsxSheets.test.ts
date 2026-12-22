// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { transformExcelToFortune, transformFortuneToExcel } from '@corbe30/fortune-excel';
import { beforeAll, describe, expect, it } from 'vitest';
import { prepareXlsx } from './prepareXlsx';
import { requestRecalculation } from './xlsxRecalculate';
import { toDisplaySheets, type Sheets } from './xlsxSheets';

// A workbook written by openpyxl: numbers without a shared style, formulas with an empty computed value (`<v/>`).
const parts = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../e2e/fixtures/openpyxl-workbook.json'), 'utf8')) as Record<string, string>;

// jsdom's Blob has no arrayBuffer(), which the importer calls.
Blob.prototype.arrayBuffer ??= function arrayBuffer(this: Blob) {
  return new Promise<ArrayBuffer>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.readAsArrayBuffer(this); });
};

async function load(): Promise<{ sheets: Sheets; uncomputed: boolean }> {
  const zip = new JSZip();
  for (const [name, xml] of Object.entries(parts)) zip.file(name, xml);
  const prepared = await prepareXlsx(await zip.generateAsync({ type: 'arraybuffer' }));
  let imported: Sheets = [];
  await transformExcelToFortune(new File([prepared.data], 'workbook.xlsx'), (value: Sheets) => { imported = value; }, () => {}, { current: null });
  return toDisplaySheets(imported, prepared.values);
}

const cellAt = (sheets: Sheets, sheet: string, r: number, c: number) => sheets.find((item) => item.name === sheet)?.celldata?.find((cell) => cell.r === r && cell.c === c)?.v;

async function save(sheets: Sheets): Promise<ArrayBuffer> {
  const all = sheets.map((sheet) => {
    const data: unknown[][] = Array.from({ length: 10 }, () => Array<unknown>(6).fill(null));
    for (const { r, c, v } of sheet.celldata ?? []) data[r][c] = v;
    return { ...sheet, data };
  });
  const ref = { current: { getAllSheets: () => all, getSheet: () => all[0] } };
  return (await transformFortuneToExcel(ref as never, undefined, false)).arrayBuffer();
}

describe('openpyxl workbook', () => {
  let loaded: { sheets: Sheets; uncomputed: boolean };
  beforeAll(async () => { loaded = await load(); });

  it('gives every number and boolean a text to draw', () => {
    expect(cellAt(loaded.sheets, '見積書', 1, 1)).toMatchObject({ v: 1, m: '1' });
    expect(cellAt(loaded.sheets, '見積書', 1, 2)).toMatchObject({ v: 480000, m: '480,000' });
    expect(cellAt(loaded.sheets, '見積書', 5, 2)).toMatchObject({ v: true, m: 'TRUE' });
    expect(cellAt(loaded.sheets, '条件', 0, 0)).toMatchObject({ v: 1000, m: '1000' });
  });

  it('computes formulas that have no computed value, across rows and sheets', () => {
    expect(cellAt(loaded.sheets, '見積書', 1, 3)).toMatchObject({ v: 480000, m: '480,000' });
    expect(cellAt(loaded.sheets, '見積書', 3, 3)).toMatchObject({ v: 900000, m: '900,000' });
    // Uses the tax rate of a row further down.
    expect(cellAt(loaded.sheets, '見積書', 4, 3)).toMatchObject({ m: '990,000' });
    expect(cellAt(loaded.sheets, '見積書', 5, 3)).toMatchObject({ v: '1000円', m: '1000円' });
  });

  it('shows the formula itself when it cannot be computed', () => {
    expect(loaded.uncomputed).toBe(true);
    expect(cellAt(loaded.sheets, '見積書', 6, 3)).toMatchObject({ v: '', m: '=NOSUCHFUNCTION(B2)' });
  });

  it('keeps numbers and formulas in the saved file', async () => {
    const saved = await JSZip.loadAsync(await requestRecalculation(await save(loaded.sheets)));
    const sheet = await saved.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(sheet).toMatch(/<c r="C2"[^>]*><v>480000<\/v><\/c>/);
    expect(sheet).toMatch(/<c r="D2"[^>]*><f>B2\*C2<\/f><v>480000<\/v><\/c>/);
    expect(sheet).toMatch(/<c r="D4"[^>]*><f>SUM\(D2:D3\)<\/f><v>900000<\/v><\/c>/);
    expect(sheet).toMatch(/<c r="D7"[^>]*><f>NOSUCHFUNCTION\(B2\)<\/f>/);
    expect(await saved.file('xl/workbook.xml')!.async('string')).toContain('fullCalcOnLoad="1"');
  });
});
