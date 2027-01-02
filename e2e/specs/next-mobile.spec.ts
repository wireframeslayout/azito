// The new screen on a phone: the menu at the bottom, the list of threads over the screen, and what "back" closes.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

const PHONE = { width: 390, height: 780 };
const ABOVE_KEYBOARD = 420;

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
const thread = (title: string) => post<{ id: number }>('/threads', { title, projectId: hub.projectId });
const bottom = (page: Page) => page.getByRole('navigation', { name: '下のメニュー' });
const place = (page: Page, name: string) => bottom(page).getByRole('button', { name: new RegExp(`^${name}`) });
const list = (page: Page) => page.getByRole('region', { name: 'スレッドの一覧' });
const row = (page: Page, name: string) => list(page).getByRole('treeitem', { name: new RegExp(name) });
// The one tab of a phone has no row: the thread's heading says which thread is shown.
const threadHeading = (page: Page, name: string) => page.getByRole('heading', { level: 2, name: new RegExp(name) });
const listScroll = (page: Page) => list(page).locator('.next-mobile-list-scroll');
const threadBack = (page: Page) => page.locator('.thread-header').filter({ visible: true }).getByRole('button', { name: '戻る', exact: true });
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const shot = async (page: Page, name: string) => {
  if (!process.env.SHOTS_DIR) return;
  // What slides in has arrived.
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

async function phone(browser: Browser, viewport = PHONE, tabs: object[] | null = null): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP', permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  await page.addInitScript(([token, saved]) => {
    sessionStorage.setItem('azito_ui_token', token!);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    if (saved && !localStorage.getItem('azito.frame.next.tabs')) localStorage.setItem('azito.frame.next.tabs', saved);
  }, [hub.harness.uiToken, tabs && JSON.stringify({ v: 1, tabs, activeId: (tabs[0] as { id: string }).id })]);
  return { context, page };
}

/** Only the visual viewport gets smaller, as with a phone's keyboard (see mobile-keyboard.spec.ts). */
const keyboard = (page: Page, open: boolean) => page.evaluate((height) => {
  Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => height });
  window.visualViewport!.dispatchEvent(new Event('resize'));
}, open ? ABOVE_KEYBOARD : page.viewportSize()!.height);

const bottomOf = async (page: Page, selector: ReturnType<Page['locator']>) => {
  const box = (await selector.boundingBox())!;
  return box.y + box.height;
};

test('goes between the list, a thread, the actions and a new thread, at 390px', async ({ browser }) => {
  test.setTimeout(120_000);
  for (let i = 1; i <= 25; i++) await thread(`見本の仕事 ${String(i).padStart(2, '0')}`);
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);

  // Nothing is open: the threads are what is shown.
  await expect(list(page)).toBeVisible();
  await expect(bottom(page).getByRole('button')).toHaveCount(5);
  await expect(place(page, 'スレッド')).toHaveAttribute('aria-current', 'page');
  for (const button of await bottom(page).getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, '390-list');

  // The list has the whole screen, and more threads than fit on it.
  await expect(row(page, '見本の仕事 01')).toBeAttached();
  await listScroll(page).evaluate((element) => { element.scrollTop = element.scrollHeight; });
  // Where the list is when the row is pressed (pressing may scroll it to the row).
  await row(page, '見本の仕事 03').tap({ trial: true });
  const scrolled = await listScroll(page).evaluate((element) => element.scrollTop);
  expect(scrolled).toBeGreaterThan(0);
  await row(page, '見本の仕事 03').tap();
  await expect(list(page)).toBeHidden();
  await expect(threadHeading(page, '見本の仕事 03')).toBeVisible();
  // Inside a thread the bottom menu is gone, and "‹" leads back.
  await expect(bottom(page)).toBeHidden();

  // What is being written in sits on the keyboard.
  const field = page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true });
  await field.fill('見本の書きかけ');
  await keyboard(page, true);
  await expect(bottom(page)).toBeHidden();
  await expect.poll(() => bottomOf(page, field)).toBeLessThanOrEqual(ABOVE_KEYBOARD);
  await keyboard(page, false);
  await shot(page, '390-thread');

  await threadBack(page).tap();
  await expect(list(page)).toBeVisible();
  expect(await listScroll(page).evaluate((element) => element.scrollTop)).toBe(scrolled);

  await place(page, 'アクション').tap();
  // The place of the bottom menu has no row of tabs and no "‹".
  await expect(page.getByRole('heading', { level: 2, name: /^アクション/ })).toBeVisible();
  await expect(page.locator('.mobile-back-bar')).toHaveCount(0);
  await expect(place(page, 'アクション')).toHaveAttribute('aria-current', 'page');

  await place(page, '新規').tap();
  const first = page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true });
  await first.fill('新しい見本の発言');
  await place(page, 'スレッド').tap();
  await place(page, '新規').tap();
  await expect(first).toHaveValue('新しい見本の発言');

  // "Back" from what was chosen in the list is the list, and the page is not left.
  await place(page, 'スレッド').tap();
  await row(page, '見本の仕事 04').tap();
  await expect(list(page)).toBeHidden();
  // Once the thread is there: a person has seen it before "back" is pressed.
  await expect(threadHeading(page, '見本の仕事 04')).toBeVisible();
  await page.goBack();
  await expect(list(page)).toBeVisible();

  // Widened and narrowed again: what was open and written is there.
  await row(page, '見本の仕事 03').tap();
  await expect(threadHeading(page, '見本の仕事 03')).toBeVisible();
  await threadBack(page).tap();
  await place(page, '新規').tap();
  await page.setViewportSize({ width: 1280, height: 780 });
  await expect(bottom(page)).toHaveCount(0);
  await expect(first).toHaveValue('新しい見本の発言');
  await page.setViewportSize(PHONE);
  await expect(bottom(page)).toBeVisible();
  await expect(first).toHaveValue('新しい見本の発言');
  expect(await overflows(page)).toBe(false);
  await context.close();
});

test('closes the sheets with "back", those of a thread too', async ({ browser }) => {
  await thread('シートを開く仕事');
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  await place(page, 'メニュー').tap();
  const menu = page.getByRole('dialog', { name: 'メニュー' });
  await expect(menu).toBeVisible();
  await shot(page, '390-menu');
  await page.goBack();
  await expect(menu).toBeHidden();
  await expect(list(page)).toBeVisible();

  await place(page, 'メニュー').tap();
  await menu.getByRole('button', { name: '設定', exact: true }).tap();
  await expect(page).toHaveURL(/\/settings\//);
  await page.goBack();
  await expect(menu).toBeHidden();
  await expect(list(page)).toBeVisible();

  await row(page, 'シートを開く仕事').tap();
  await expect(threadHeading(page, 'シートを開く仕事')).toBeVisible();
  // The "+" of the thread is open: "back" closes it, and nothing else changes.
  await page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).tap();
  const plus = page.getByRole('dialog', { name: 'タブを追加' });
  await expect(plus).toBeVisible();
  await page.goBack();
  await expect(plus).toBeHidden();
  await expect(list(page)).toBeHidden();
  await expect(threadHeading(page, 'シートを開く仕事')).toBeVisible();
  await context.close();
});

test('has its five places at 320px and on a phone on its side, and keeps a toast above them', async ({ browser }) => {
  await thread('幅の狭い仕事');
  const { context, page } = await phone(browser, { width: 320, height: 640 });
  await page.goto(hub.harness.baseUrl);
  for (const viewport of [{ width: 320, height: 640 }, { width: 667, height: 375 }]) {
    await page.setViewportSize(viewport);
    await expect(bottom(page).getByRole('button')).toHaveCount(5);
    for (const button of await bottom(page).getByRole('button').all()) await expect(button).toBeInViewport({ ratio: 1 });
    expect(await overflows(page)).toBe(false);
    await shot(page, `${viewport.width}-list`);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  const held = (await row(page, '幅の狭い仕事').boundingBox())!;
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: held.x + 40, y: held.y + held.height / 2 }] });
  await page.waitForTimeout(700);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.getByRole('button', { name: 'リンクをコピー' }).tap();
  const toast = page.getByText('リンクをコピーしました');
  await expect(toast).toBeVisible();
  await expect.poll(async () => (await bottomOf(page, toast)) <= (await bottom(page).boundingBox())!.y).toBe(true);

  await row(page, '幅の狭い仕事').tap();
  expect(await overflows(page)).toBe(false);
  await shot(page, '320-thread');
  await context.close();
});

test('gives up the menu to a terminal\'s keys, and types nothing into the terminal on the way back', async ({ browser }) => {
  test.setTimeout(120_000);
  const agent = await hub.harness.startFakeAgent('next-mobile', 'keys', { supervised: false, recordInput: true });
  const { id } = await post<{ id: number }>(`/projects/${hub.projectId}/windows`, { server_name: 'local', tmux_target: agent.target, label: '見本の端末', window_type: 'terminal' });
  const { context, page } = await phone(browser);
  const sockets = new Set<object>();
  page.on('websocket', (ws) => {
    if (!/[?&]windowId=/.test(ws.url())) return;
    sockets.add(ws);
    ws.on('close', () => sockets.delete(ws));
  });
  await page.goto(`${hub.harness.baseUrl}/?server=local&windowId=${id}`);
  await expect(page.locator('.xterm-screen')).toBeVisible();
  const keys = page.getByRole('button', { name: 'タブスイッチャーを開く' });
  await expect(keys).toBeVisible();
  await expect(bottom(page)).toBeHidden();
  await expect.poll(() => sockets.size).toBe(1);

  // A conversion is under way when the list is asked for.
  await page.locator('.xterm').tap();
  const ime = await context.newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
  await keys.tap();
  const tabs = page.getByRole('dialog', { name: '開いているタブ' });
  await expect(tabs).toBeVisible();
  await shot(page, '390-tabs');
  await tabs.getByRole('button', { name: 'スレッドの一覧' }).tap();
  await expect(list(page)).toBeVisible();
  await expect(bottom(page)).toBeVisible();
  await expect.poll(() => sockets.size).toBe(0);
  await page.keyboard.type('xyz');
  await page.waitForTimeout(500);
  const before = agent.readInput();

  await page.goBack();
  await expect(page.locator('.xterm-screen')).toBeVisible();
  await expect.poll(() => sockets.size).toBe(1);
  await page.waitForTimeout(1000);
  expect(agent.readInput()).toBe(before);
  expect(agent.readInput()).not.toContain('xyz');
  await context.close();
  await hub.harness.deleteWindow(id);
});

test('keeps an unsaved file through "back", pressed again and again', async ({ browser }) => {
  const file = path.join(hub.projectDir, 'memo.txt');
  fs.writeFileSync(file, '最初の行\n');
  const { context, page } = await phone(browser, PHONE, [{ id: `file:local:${file}`, kind: 'file', title: 'memo.txt', openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } }]);
  page.on('dialog', (dialog) => void dialog.dismiss());
  await page.goto(hub.harness.baseUrl);
  const editor = page.locator('.cm-content').filter({ visible: true });
  await editor.tap();
  await page.keyboard.type('書きかけ');
  await place(page, 'スレッド').tap();
  await place(page, 'プロジェクト').tap();
  await expect(page).toHaveURL(/\/projects$/);
  await place(page, 'メニュー').tap();
  for (let i = 0; i < 8; i++) await page.evaluate(() => { history.back(); });
  await page.waitForTimeout(1000);
  await expect(editor).toContainText('書きかけ');
  await context.close();
});
