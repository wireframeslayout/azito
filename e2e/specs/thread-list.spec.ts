// The thread list of the new screen's sidebar, through a real hub and a scripted `claude`.
import { randomUUID } from 'node:crypto';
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
const bottom = (page: Page, name: RegExp) => page.getByRole('navigation', { name: '下のメニュー' }).getByRole('button', { name });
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
  // A thread has no bottom menu: "‹" goes back the way one came, screen by screen, to the list.
  const list = page.getByRole('region', { name: 'スレッドの一覧' });
  await expect(async () => {
    if (await list.isHidden()) await page.locator('[data-mobile-back]').filter({ visible: true }).click({ timeout: 2_000 });
    await expect(list).toBeVisible({ timeout: 2_000 });
  }).toPass();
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
  await bottom(page, /^スレッド/).tap();
  await row(page, '指で押す仕事').tap({ trial: true });
  const box = (await row(page, '指で押す仕事').boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const touch = await context.newCDPSession(page);
  // A newer thread takes the first place, once the finger is lifted. The list that has it is held back until the finger is
  // on the row: making the thread with the finger already down could outlast a long press.
  let letThrough = () => {};
  const gate = new Promise<void>((resolve) => { letThrough = resolve; });
  let held = 0;
  await page.route('**/api/threads?*', async (route) => {
    held += 1;
    await gate;
    await route.continue();
  });
  await thread('あとから来た仕事');
  await expect.poll(() => held).toBeGreaterThan(0);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  const listed = page.waitForResponse((res) => res.url().includes('/api/threads?') && res.ok());
  letThrough();
  await listed;
  await expect(row(page, 'あとから来た仕事')).toHaveCount(0);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // The one tab of a phone has no row: the thread's heading says which thread was opened.
  await expect(page.getByRole('heading', { level: 2, name: /指で押す仕事/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /あとから来た仕事/ })).toHaveCount(0);
  await context.close();
});

test('opens the row a finger is on while the active windows under the list grow, at 390px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await thread('窓が増える間に押す仕事');
  await page.goto(hub.harness.baseUrl);
  await row(page, '窓が増える間に押す仕事').tap({ trial: true });
  const pressed = row(page, '窓が増える間に押す仕事');
  const before = (await pressed.boundingBox())!;
  // A press held for real would be a long one: the events are sent by themselves.
  await pressed.dispatchEvent('pointerdown', { pointerId: 1, isPrimary: true, pointerType: 'touch' });
  // Three conversations start working: each is a row under the list. Its title is cut to the start of the message.
  const working = page.locator('.aw-pinned').getByRole('button', { name: /hold:/ });
  const were = await working.count();
  for (let i = 0; i < 3; i++) {
    const { id } = await post<{ id: number }>('/sessions', { projectId: hub.projectId, serverName: 'local' });
    await post(`/sessions/${id}/turns`, { id: randomUUID(), text: `hold:${path.join(hub.harness.rootDir, 'never-ends')}` });
  }
  await expect.poll(() => working.count()).toBeGreaterThanOrEqual(were + 3);
  expect((await pressed.boundingBox())!.y).toBe(before.y);
  await pressed.dispatchEvent('click');
  await expect(page.getByRole('heading', { level: 2, name: /窓が増える間に押す仕事/ })).toBeVisible();
  await context.close();
});

test('removes only the history row a finger is on although the rows move before it is lifted, at 390px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    const past = (id: number) => ({ serverName: 'local', target: `past:${id}`, label: `履歴の${id}件目`, finishedAt: Date.now() - id, seenAt: Date.now() });
    localStorage.setItem('active-windows-finished', JSON.stringify([past(1), past(2)]));
  }, [hub.harness.uiToken]);
  const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await page.goto(hub.harness.baseUrl);
  const pinned = page.locator('.aw-pinned');
  await pinned.getByRole('button', { name: /^終わったウィンドウ/ }).tap();
  // The second one: with a row added above, the first one's "×" comes to where the finger is.
  const remove = page.getByRole('button', { name: '履歴から削除' }).nth(1);
  await remove.scrollIntoViewIfNeeded();
  await remove.tap({ trial: true });
  const box = (await remove.boundingBox())!;
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  // A conversation starts working: its row comes above the history, which moves down.
  const working = pinned.getByRole('button', { name: /hold:/ });
  const before = await working.count();
  const { id } = await post<{ id: number }>('/sessions', { projectId: hub.projectId, serverName: 'local' });
  await post(`/sessions/${id}/turns`, { id: randomUUID(), text: `hold:${path.join(hub.harness.rootDir, 'never-ends')}` });
  await expect.poll(() => working.count()).toBeGreaterThan(before);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(pinned.getByText('履歴の2件目')).toHaveCount(0);
  await expect(pinned.getByText('履歴の1件目')).toHaveCount(1);
  await context.close();
});
