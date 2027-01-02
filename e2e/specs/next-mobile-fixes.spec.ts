// The new screen on a phone: what "back" and "forward" do around sheets and questions, what is not to be lost, and the
// sizes of things.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 10_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
const thread = (title: string) => post<{ id: number }>('/threads', { title, projectId: hub.projectId });
const bottom = (page: Page) => page.getByRole('navigation', { name: '下のメニュー' });
const place = (page: Page, name: string) => bottom(page).getByRole('button', { name: new RegExp(`^${name}`) });
const list = (page: Page) => page.getByRole('region', { name: 'スレッドの一覧' });
const row = (page: Page, name: string) => list(page).getByRole('treeitem', { name: new RegExp(name) });
const menu = (page: Page) => page.getByRole('dialog', { name: 'メニュー' });
const question = (page: Page) => page.getByRole('alertdialog');
/** The browser's own buttons. */
const back = (page: Page) => page.evaluate(() => history.back());
const forward = (page: Page) => page.evaluate(() => history.forward());
/** A finger held on a row of the list: its menu. */
async function longPress(page: Page, target: ReturnType<Page['locator']>): Promise<void> {
  const box = (await target.boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 40, y: box.y + box.height / 2 }] });
  await page.waitForTimeout(700);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
/** "Close tab" in the "…" of the band with "back". */
async function closeShown(page: Page): Promise<void> {
  await page.locator('.mobile-back-more').filter({ visible: true }).tap();
  await page.getByRole('dialog', { name: 'この画面のメニュー' }).getByRole('button', { name: 'タブを閉じる' }).tap();
}
const settle = (page: Page) => page.waitForTimeout(400);

interface Seed { tabs?: object[]; storage?: Record<string, string> }

async function phone(browser: Browser, { tabs, storage = {} }: Seed = {}, viewport = { width: 390, height: 780 }) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  const saved = tabs && JSON.stringify({ v: 1, tabs, activeId: (tabs[0] as { id: string }).id });
  await page.addInitScript(([token, entries]) => {
    sessionStorage.setItem('azito_ui_token', token as string);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    for (const [key, value] of Object.entries(entries as Record<string, string>)) {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
    }
  }, [hub.harness.uiToken, { ...storage, ...(saved ? { 'azito.frame.next.tabs': saved } : {}) }] as const);
  return { context, page };
}

function fileTab(name: string) {
  const file = path.join(hub.projectDir, name);
  fs.writeFileSync(file, '最初の行\n');
  return { id: `file:local:${file}`, kind: 'file', title: name, openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } };
}

const editor = (page: Page) => page.locator('.cm-content').filter({ visible: true });
async function write(page: Page) {
  await editor(page).tap();
  await page.keyboard.type('書きかけ');
}

async function switchFrame(page: Page) {
  await place(page, 'メニュー').tap();
  await menu(page).getByRole('button', { name: 'いまの画面に戻す' }).tap();
}

test('shows no count of actions when nothing waits', async ({ browser }) => {
  const { context, page } = await phone(browser);
  const read = page.waitForResponse((res) => res.url().includes('/api/waiting-items') && res.ok());
  await page.goto(hub.harness.baseUrl);
  await read;
  await settle(page);
  await expect(bottom(page).getByRole('button', { name: 'アクション', exact: true })).toBeVisible();
  await expect(bottom(page).locator('.next-mobile-nav-count')).toHaveCount(0);
  await context.close();
});

test('lists thirty threads at first on the whole screen', async ({ browser }) => {
  for (let i = 1; i <= 35; i++) await thread(`多い仕事 ${String(i).padStart(2, '0')}`);
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  await expect(row(page, '多い仕事 06')).toBeAttached();
  await expect(row(page, '多い仕事 05')).toHaveCount(0);
  await expect(row(page, 'ほか 5 件')).toBeAttached();
  await context.close();
});

test('stays where it is on "forward" while the menu of a row is open', async ({ browser }) => {
  await thread('進むで替わらない仕事');
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  await row(page, '進むで替わらない仕事').tap();
  await expect(list(page)).toBeHidden();
  await back(page);
  await expect(list(page)).toBeVisible();
  await longPress(page, row(page, '進むで替わらない仕事'));
  const sheet = page.getByRole('dialog', { name: '進むで替わらない仕事' });
  await expect(sheet).toBeVisible();
  await forward(page);
  await settle(page);
  await expect(list(page)).toBeVisible();
  await context.close();
});

test('keeps the focus on the screen when closing the last tab brings the list', async ({ browser }) => {
  const { context, page } = await phone(browser, { tabs: [fileTab('last.txt')] });
  await page.goto(hub.harness.baseUrl);
  await expect(editor(page)).toBeVisible();
  await closeShown(page);
  await expect(list(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.next-mobile-list, .next-mobile-nav'))).toBe(true);
  await context.close();
});

for (const covered of [false, true]) {
  test(`asks before going to the current screen with an unsaved file ${covered ? 'behind the list' : 'on screen'}`, async ({ browser }) => {
    const { context, page } = await phone(browser, { tabs: [fileTab(`unsaved-${covered}.txt`)] });
    await page.goto(hub.harness.baseUrl);
    await write(page);
    if (covered) await place(page, 'スレッド').tap();
    await switchFrame(page);
    await expect(question(page)).toContainText(`unsaved-${covered}.txt`);
    await question(page).getByRole('button', { name: 'キャンセル' }).tap();
    await expect(question(page)).toHaveCount(0);
    await expect(bottom(page)).toBeVisible();
    await context.close();
  });
}

test('takes "back" as cancel while it asks about an unsaved file, and can be used afterwards', async ({ browser }) => {
  const { context, page } = await phone(browser, { tabs: [fileTab('asked.txt')] });
  await page.goto(hub.harness.baseUrl);
  await write(page);
  await closeShown(page);
  await expect(question(page)).toBeVisible();
  await back(page);
  await expect(question(page)).toHaveCount(0);
  await expect(editor(page)).toContainText('書きかけ');
  // The file has no bottom menu taken from it.
  await place(page, 'メニュー').tap();
  await expect(menu(page)).toBeVisible();
  await context.close();
});

test('closes the "+" of a thread with "back", without leaving the app', async ({ browser }) => {
  const { id } = await thread('足すシートの仕事');
  const { context, page } = await phone(browser);
  await page.goto('about:blank');
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  const plus = page.getByRole('dialog', { name: 'タブを追加' });
  await page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).tap();
  await expect(plus).toBeVisible();
  await back(page);
  await expect(plus).toBeHidden();
  await expect(list(page)).toBeHidden();
  await expect(page.getByRole('heading', { level: 2, name: /足すシートの仕事/ })).toBeVisible();
  // Closed by itself, it leaves nothing behind for "back" to go through.
  const length = await page.evaluate(() => history.state.idx as number);
  await page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).tap();
  await expect(plus).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(plus).toBeHidden();
  await expect.poll(() => page.evaluate(() => history.state.idx as number)).toBe(length);
  await context.close();
});

test('closes the menu at a button with "back", without leaving the app', async ({ browser }) => {
  const { id } = await thread('ボタンのメニューの仕事');
  const { context, page } = await phone(browser);
  await page.goto('about:blank');
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('button', { name: 'スレッドのメニュー' }).filter({ visible: true }).tap();
  const opened = page.getByRole('dialog', { name: 'スレッドのメニュー' });
  await expect(opened).toBeVisible();
  await back(page);
  await expect(opened).toBeHidden();
  await expect(page.getByRole('heading', { level: 2, name: /ボタンのメニューの仕事/ })).toBeVisible();
  await context.close();
});

test('has rows of the active windows a finger can press', async ({ browser }) => {
  const ended = [{ serverName: 'local', target: 'past:1', label: '履歴の窓', finishedAt: Date.now(), seenAt: Date.now() }];
  const { context, page } = await phone(browser, { storage: { 'active-windows-finished': JSON.stringify(ended) } });
  await page.goto(hub.harness.baseUrl);
  const folded = list(page).getByRole('button', { name: /^終わったウィンドウ/ });
  expect((await folded.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await folded.tap();
  const open = list(page).getByRole('button', { name: /履歴の窓/ });
  await expect(open).toBeVisible();
  expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await context.close();
});

test('cuts no name of the bottom menu at twice the size', async ({ browser }) => {
  const { context, page } = await phone(browser, {}, { width: 195, height: 420 });
  await page.goto(hub.harness.baseUrl);
  await expect(bottom(page)).toBeVisible();
  const cut = await bottom(page).locator('.next-mobile-nav-label').evaluateAll((labels) => labels
    .filter((label) => label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight + 1)
    .map((label) => label.textContent));
  expect(cut).toEqual([]);
  await context.close();
});

test('lets nothing under it show through the list, with a theme over the whole screen', async ({ browser }) => {
  const theme = { version: 1, global: { palette: { background: '#101020', foreground: '#eeeeee' }, background: { scope: 'app' } }, customThemes: {}, projectOverrides: {} };
  const { context, page } = await phone(browser, { storage: { 'azito-terminal-theme': JSON.stringify(theme) } });
  await page.goto(hub.harness.baseUrl);
  await expect(list(page)).toBeVisible();
  // The list has the page's own ground, which may be see-through: what is under it is not drawn.
  await expect(page.locator('.next-frame')).toHaveCSS('opacity', '0');
  await context.close();
});
