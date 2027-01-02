// The tabs of the new screen in two panes: a conversation beside a file, both kept across a reload, and one row where
// there is no room for two.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const composer = (page: Page) => page.getByRole('combobox', { name: 'プロンプトを入力…' });
const editor = (page: Page) => page.locator('.cm-content').filter({ visible: true });
const titles = (page: Page, row: string) => page.getByRole('tablist', { name: row }).getByRole('tab');
const widthOf = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!.width;
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('puts a conversation and a file side by side, and brings both back after a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}`);
  await page.getByRole('button', { name: 'チャット', exact: true }).click();
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await page.getByRole('textbox', { name: '最初の発言' }).fill('こんにちは');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByText('done', { exact: true })).toHaveCount(1);
  const [{ id }] = await hub.harness.api<{ id: number }[]>(`/sessions?projectId=${hub.projectId}`);

  const file = path.join(hub.projectDir, 'long.txt');
  fs.writeFileSync(file, Array.from({ length: 300 }, (_, i) => `${i + 1} 行目`).join('\n'));
  await page.evaluate((value) => {
    localStorage.setItem('azito.workspaceFrame', 'next');
    localStorage.setItem('azito.frame.next.tabs', value);
  }, JSON.stringify({
    v: 1,
    activeId: `file:local:${file}`,
    tabs: [
      { id: `chat:${id}`, kind: 'chat', title: null, openerId: null, data: { projectId: hub.projectId, sessionId: id } },
      { id: `file:local:${file}`, kind: 'file', title: 'long.txt', openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } },
    ],
  }));
  await page.reload();

  await editor(page).click();
  await page.keyboard.type('書きかけ');
  const scroller = page.locator('.cm-scroller').filter({ visible: true });
  await scroller.evaluate((element) => { element.scrollTop = 1200; });
  const field = await editor(page).elementHandle();

  await page.getByRole('button', { name: '右に分ける' }).click();
  await expect(titles(page, '左のタブ')).toHaveCount(1);
  await expect(titles(page, '右のタブ')).toHaveCount(1);
  expect(await field!.evaluate((element) => element.isConnected)).toBe(true);
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(600);
  await composer(page).fill('左の書きかけ');
  await expect(composer(page)).toBeVisible();

  // Dragged with the mouse: onto the other pane's content, which leaves one pane, then onto the right edge of it.
  const content = page.locator('.next-tab-split');
  const box = (await content.boundingBox())!;
  await titles(page, '右のタブ').first().dragTo(content, { targetPosition: { x: box.width * 0.25, y: box.height / 2 } });
  await expect(titles(page, '開いているタブ')).toHaveCount(2);
  await titles(page, '開いているタブ').filter({ hasText: 'long.txt' }).dragTo(content, { targetPosition: { x: box.width - 20, y: box.height / 2 } });
  await expect(titles(page, '右のタブ')).toHaveText([/long\.txt/]);
  expect(await field!.evaluate((element) => element.isConnected)).toBe(true);
  await expect(composer(page)).toHaveValue('左の書きかけ');
  await expect(page.locator('[role="tabpanel"]:visible').first()).toHaveCSS('pointer-events', 'auto');

  // The divider stops where a pane would go under 300px.
  const divider = page.getByRole('separator', { name: '区画の境目' });
  await divider.focus();
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowLeft');
  expect(await widthOf(page, '[role="tabpanel"]:visible')).toBeGreaterThanOrEqual(300);
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('1440-dark.png') });
  const ratio = await divider.getAttribute('aria-valuenow');

  // A reload warns of the edit of the file; leaving is chosen.
  page.on('dialog', (dialog) => { void dialog.accept(); });
  await page.reload();
  await expect(titles(page, '左のタブ')).toHaveCount(1);
  await expect(titles(page, '右のタブ')).toHaveCount(1);
  await expect(divider).toHaveAttribute('aria-valuenow', ratio!);
  await expect(composer(page)).toHaveValue('左の書きかけ');
  await expect(editor(page)).toBeVisible();

  await page.evaluate(() => localStorage.setItem('azito-terminal-theme', JSON.stringify({
    version: 1, global: { palette: { background: '#ffffff', foreground: '#111111' }, background: { scope: 'app' } }, customThemes: {}, projectOverrides: {},
  })));
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('1440-light.png') });

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    // A phone has no row of the screen's tabs, nor buttons that cannot be used: the tab on screen has "‹" and its name.
    await expect(titles(page, '開いているタブ')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '分割をやめる' })).toHaveCount(0);
    await expect(page.locator('[data-mobile-back]').filter({ visible: true })).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`${width}-light.png`) });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(titles(page, '左のタブ')).toHaveCount(1);
  await expect(titles(page, '右のタブ')).toHaveCount(1);

  // Narrowed again, to the conversation by way of the list: what was written on the left is there.
  await page.setViewportSize({ width: 390, height: 700 });
  await page.getByRole('navigation', { name: '下のメニュー' }).getByRole('button', { name: /^スレッド/ }).click();
  await page.getByRole('region', { name: 'スレッドの一覧' }).getByRole('treeitem').first().click();
  await expect(composer(page)).toHaveValue('左の書きかけ');
});
