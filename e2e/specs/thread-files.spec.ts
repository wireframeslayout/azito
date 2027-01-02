// The files inside a thread of the new screen: the list and the file in one tab, wide, narrow and by touch.
import { writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => {
  hub = await startChatHub();
  writeFileSync(path.join(hub.projectDir, 'alpha.txt'), 'alpha\n');
  writeFileSync(path.join(hub.projectDir, 'beta.txt'), 'beta\n');
});
test.afterAll(async () => { await hub.stop(); });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const list = (page: Page) => page.locator('.files-list').filter({ visible: true });
const content = (page: Page) => page.locator('.files-content').filter({ visible: true });
const row = (page: Page, name: string) => page.locator('.files-list .row-hover', { hasText: name });
const editor = (page: Page) => content(page).locator('.cm-content');
const fileTab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

/** A new thread of the project, with a files tab opened from "+". */
async function openFiles(page: Page, title: string): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title, projectId: hub.projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).first().click();
  const sheet = page.getByRole('dialog', { name: 'タブを追加' });
  // A narrow screen has a sheet, a wide one a menu: whichever comes.
  await sheet.getByRole('button', { name: 'ファイル' }).or(page.getByRole('menuitem', { name: 'ファイル' })).click();
  await expect(row(page, 'alpha.txt')).toBeVisible();
}

test('a file is edited, kept when the person stays, saved, and back after a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFiles(page, 'ファイルを直す');
  await expect(content(page)).toContainText('左の一覧からファイルを選択');
  // By the keyboard alone.
  await row(page, 'alpha.txt').focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: '名前の変更' })).toBeVisible();
  await page.keyboard.press('Escape');
  await row(page, 'alpha.txt').focus();
  await page.keyboard.press('Enter');
  await expect(editor(page)).toContainText('alpha');
  await expect(fileTab(page, 'alpha.txt')).toBeVisible();
  await shot(page, 'wide');

  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('mine');
  await row(page, 'beta.txt').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('alpha.txt');
  await shot(page, 'ask');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(editor(page)).toContainText('mine');
  await expect(row(page, 'alpha.txt')).toHaveClass(/row-selected/);
  await expect(row(page, 'beta.txt')).not.toHaveClass(/row-selected/);

  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => readFileSync(path.join(hub.projectDir, 'alpha.txt'), 'utf8')).toContain('mine');
  await page.reload();
  await expect(editor(page)).toContainText('mine');
  await expect(row(page, 'alpha.txt')).toHaveClass(/row-selected/);
  await expect(fileTab(page, 'alpha.txt')).toBeVisible();

  // The list is put away, the button stays where it was, and that is kept.
  const toggle = page.getByRole('button', { name: 'ファイル一覧を隠す' });
  const before = await toggle.boundingBox();
  await toggle.click();
  const shown = page.getByRole('button', { name: 'ファイル一覧を表示' });
  expect(await shown.boundingBox()).toEqual(before);
  await page.reload();
  await expect(shown).toBeVisible();
  await expect(editor(page)).toContainText('mine');
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 720 } });

  test('one of the two is shown, and a row that moves under the finger is not opened for another', async ({ page }) => {
    await openFiles(page, '電話で見る');
    await shot(page, 'phone-list');
    await row(page, 'beta.txt').tap();
    await expect(editor(page)).toContainText('beta');
    await expect(list(page)).toHaveCount(0);
    await shot(page, 'phone-file');
    await page.getByRole('button', { name: 'ファイル一覧を表示' }).tap();
    await expect(list(page)).toHaveCount(1);
    await row(page, 'alpha.txt').tap();
    await expect(editor(page)).toContainText('alpha');
    await page.getByRole('button', { name: 'ファイル一覧を表示' }).tap();

    // The list is read again, and answered while a finger is on a row: a file comes in above it.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/api/servers/*/files?*', async (route) => { await held; await route.continue(); });
    writeFileSync(path.join(hub.projectDir, 'aaa.txt'), 'aaa\n');
    await list(page).getByTitle('更新', { exact: true }).tap();
    const box = (await row(page, 'beta.txt').boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    release();
    await expect(row(page, 'aaa.txt')).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(editor(page)).toContainText('beta');

    await page.setViewportSize({ width: 320, height: 640 });
    await expect.poll(() => noSideScroll(page)).toBe(true);
    await shot(page, 'phone-320-file');
    await page.getByRole('button', { name: 'ファイル一覧を表示' }).tap();
    await expect.poll(() => noSideScroll(page)).toBe(true);
    await shot(page, 'phone-320-list');
  });
});
