// The thread list of the new screen's sidebar, through a real hub and a scripted `claude`.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const thread = (title: string) => hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title, projectId: hub.projectId }) });
const row = (page: Page, name: string) => page.getByRole('tree', { name: 'スレッド' }).getByRole('treeitem', { name: new RegExp(name) });
const input = (page: Page) => page.getByRole('combobox', { name: 'プロンプトを入力…' }).filter({ visible: true });
async function say(page: Page, text: string): Promise<void> {
  await input(page).fill(text);
  await page.getByRole('button', { name: '送信（Ctrl/Cmd+Enter）' }).filter({ visible: true }).click();
}
async function start(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill(text);
  await page.getByRole('button', { name: '開始' }).click();
}

test('marks a new reply and a question, and keeps what was opened across a reload', async ({ page }) => {
  test.setTimeout(120_000);
  const first = await thread('ひとつめの仕事');
  const second = await thread('ふたつめの仕事');
  await hub.harness.api(`/threads/${first.id}/subthreads`, { method: 'POST', body: JSON.stringify({ title: '下の仕事' }) });
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/?thread=${second.id}`);

  // An answer that waits for a file: it ends while another thread is in front.
  const go = path.join(hub.harness.rootDir, 'go');
  await start(page, `hold:${go}`);
  await page.getByRole('alertdialog', { name: 'このフォルダーを信頼しますか' }).getByRole('button', { name: '信頼する' }).click();
  await expect(row(page, 'ふたつめの仕事')).toContainText('動いています');
  await row(page, 'ひとつめの仕事').click();
  await expect(row(page, 'ひとつめの仕事')).toHaveAttribute('aria-selected', 'true');
  fs.writeFileSync(go, '');
  await expect(row(page, 'ふたつめの仕事')).toContainText('新しい返事があります');
  await row(page, 'ふたつめの仕事').click();
  await expect(row(page, 'ふたつめの仕事')).not.toContainText('新しい返事があります');

  await say(page, 'ask');
  await expect(row(page, 'ふたつめの仕事')).toContainText('自分の番が 1 件');

  await row(page, 'ひとつめの仕事').focus();
  await page.keyboard.press('ArrowRight');
  await expect(row(page, '下の仕事')).toBeVisible();
  await page.reload();
  await expect(row(page, '下の仕事')).toBeVisible();
  await expect(row(page, 'ひとつめの仕事')).toHaveAttribute('aria-expanded', 'true');

  await page.setViewportSize({ width: 320, height: 720 });
  await page.getByRole('button', { name: 'メニュー', exact: true }).click();
  await expect(row(page, '下の仕事')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test('opens the row a finger is on although the list changes before it is lifted, at 390px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await thread('指で押す仕事');
  await page.goto(hub.harness.baseUrl);
  await page.getByRole('button', { name: 'メニュー', exact: true }).tap();
  // Waits for the sheet to stop sliding in: the finger is put where the row stays.
  await row(page, '指で押す仕事').tap({ trial: true });
  const box = (await row(page, '指で押す仕事').boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  // A newer thread takes the first place, once the finger is lifted.
  const listed = page.waitForResponse((res) => res.url().includes('/api/threads?') && res.ok());
  await thread('あとから来た仕事');
  await listed;
  await expect(row(page, 'あとから来た仕事')).toHaveCount(0);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByRole('tab', { name: /指で押す仕事/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: /あとから来た仕事/ })).toHaveCount(0);
  await context.close();
});
