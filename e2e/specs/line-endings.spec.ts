// A file saved from the screen keeps its line endings, compared byte for byte on a real hub.
import { writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

const CRLF = '\ufeff@echo off\r\necho one\r\necho two\r\n';
const MIXED = 'one\r\ntwo\nthree\r\n';

let hub: ChatHub;
test.beforeAll(async () => {
  hub = await startChatHub();
  writeFileSync(path.join(hub.projectDir, 'run.bat'), CRLF);
  writeFileSync(path.join(hub.projectDir, 'mixed.txt'), MIXED);
});
test.afterAll(async () => { await hub.stop(); });

const file = (name: string) => path.join(hub.projectDir, name);
const bytes = (name: string) => readFileSync(file(name), 'utf8');
const content = (page: Page) => page.locator('.files-content').filter({ visible: true });
const row = (page: Page, name: string) => page.locator('.files-list .row-hover', { hasText: name });
const editor = (page: Page) => content(page).locator('.cm-content');
const statusBar = (page: Page) => content(page).getByRole('status', { name: 'エディタの状態' });
const save = (page: Page) => page.keyboard.press('ControlOrMeta+s');

async function openFile(page: Page, name: string): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: `改行 ${name}`, projectId: hub.projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).first().click();
  const sheet = page.getByRole('dialog', { name: 'タブを追加' });
  await sheet.getByRole('button', { name: 'ファイル' }).or(page.getByRole('menuitem', { name: 'ファイル' })).click();
  await row(page, name).click();
  await expect(editor(page)).toContainText('two');
}

/** Types at the end of the line that reads `text`. */
async function typeAfter(page: Page, text: string, typed: string): Promise<void> {
  await editor(page).locator('.cm-line', { hasText: text }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(typed);
}

test('a CRLF file keeps every byte but the edited line, and undoing leaves nothing unsaved', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFile(page, 'run.bat');
  await expect(statusBar(page)).toContainText('CRLF');
  const saveButton = content(page).getByRole('button', { name: '保存', exact: true });
  await expect(saveButton).toHaveCount(0);

  await typeAfter(page, 'echo two', '!');
  await expect(saveButton).toBeVisible();
  await page.keyboard.press('Backspace');
  await expect(saveButton).toHaveCount(0);

  await typeAfter(page, 'echo one', '!');
  await save(page);
  await expect.poll(() => bytes('run.bat')).toBe(CRLF.replace('echo one', 'echo one!'));
  await expect(saveButton).toHaveCount(0);
});

test('a mixed file keeps the untouched endings, and a change elsewhere is compared by its endings', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFile(page, 'mixed.txt');
  await expect(statusBar(page)).toContainText('混在');
  await typeAfter(page, 'two', '!');
  await page.keyboard.press('Enter');
  await page.keyboard.type('added');
  await save(page);
  await expect.poll(() => bytes('mixed.txt')).toBe('one\r\ntwo!\nadded\nthree\r\n');

  writeFileSync(file('mixed.txt'), 'one\ntwo!\nadded\nthree\n');
  await typeAfter(page, 'three', '!');
  await save(page);
  await content(page).getByRole('button', { name: '変更を比較' }).click();
  const diff = page.getByRole('dialog');
  await expect(diff.getByText('CRLF', { exact: true }).first()).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the line endings are shown without the page scrolling sideways', async ({ page }) => {
    await openFile(page, 'run.bat');
    await expect(statusBar(page)).toContainText('CRLF');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // At the narrowest width, with the unsaved mark beside it, nothing of the bar is cut off.
    await page.setViewportSize({ width: 320, height: 700 });
    await typeAfter(page, 'echo two', '!');
    await expect(statusBar(page)).toContainText('未保存');
    expect(await statusBar(page).evaluate((bar) => bar.scrollWidth <= bar.clientWidth)).toBe(true);
  });
});
