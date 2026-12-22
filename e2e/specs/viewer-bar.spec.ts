import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { test, expect } from '../fixtures/test';

// 開いたファイルの帯: openpyxl が作ったブック（数値と、計算済みの値が無い数式）を見る → 編集 → 保存。
test('an openpyxl workbook shows its numbers, and saving keeps numbers and formulas', async ({ app, harness }) => {
  app.setDefaultTimeout(10000);
  const dir = path.join(harness.rootDir, 'viewer-bar');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'estimate.xlsx');
  const zip = new JSZip();
  const parts = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/openpyxl-workbook.json'), 'utf8')) as Record<string, string>;
  for (const [name, xml] of Object.entries(parts)) zip.file(name, xml);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  const project = await harness.createProject('viewer-bar');
  await harness.api(`/projects/${project}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });
  await app.goto(`${harness.baseUrl}/workspace/${project}`);
  await app.getByTitle('ファイル', { exact: true }).click();
  await app.getByText('estimate.xlsx', { exact: true }).click();

  // Viewing: only the table and the sheet tabs, and no save button.
  await expect(app.locator('.luckysheet-cell-sheettable')).toBeVisible();
  await expect(app.locator('.fortune-toolbar')).toHaveCount(0);
  // Nothing opens a sheet's menu here: its arrow shows only while editing.
  await expect(app.locator('.luckysheet-sheets-item-function').first()).toBeHidden();
  await expect(app.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);

  await app.getByRole('button', { name: '編集', exact: true }).click();
  await expect(app.locator('.fortune-toolbar')).toBeVisible();
  await expect(app.locator('.luckysheet-sheets-item-function').first()).toBeVisible();
  await expect(app.getByRole('button', { name: '編集を終える' })).toBeVisible();
  await expect(app.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);

  await app.locator('.luckysheet-cell-sheettable').click({ position: { x: 240, y: 30 } });
  await app.keyboard.type('3');
  await app.keyboard.press('Enter');
  const saved = app.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith('/files/binary'));
  await app.getByRole('button', { name: '保存', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(app.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);

  const sheet = await (await JSZip.loadAsync(fs.readFileSync(file))).file('xl/worksheets/sheet1.xml')!.async('string');
  expect(sheet).toMatch(/<c r="B2"[^>]*><v>3<\/v><\/c>/);
  expect(sheet).toMatch(/<c r="C2"[^>]*><v>480000<\/v><\/c>/);
  expect(sheet).toMatch(/<c r="D2"[^>]*><f>B2\*C2<\/f><v>1440000<\/v><\/c>/);
  expect(sheet).toMatch(/<c r="D4"[^>]*><f>SUM\(D2:D3\)<\/f><v>1860000<\/v><\/c>/);
});
