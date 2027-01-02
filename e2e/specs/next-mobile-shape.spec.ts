// The phone's frame and list of the new screen: "back" by the button at the top left and by the browser (which a swipe is),
// the list's parts, the active windows under it, and what is given up to the height of a thread and of an item.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

const PHONE = { width: 390, height: 780 };

let hub: ChatHub;
test.beforeAll(async () => {
  hub = await startChatHub();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: hub.projectDir });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(hub.projectDir, 'memo.txt'), 'first\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  writeFileSync(path.join(hub.projectDir, 'memo.txt'), 'second\n');
});
test.afterAll(async () => { await hub.stop(); });

const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
const thread = (title: string) => post<{ id: number }>('/threads', { title, projectId: hub.projectId });

const list = (page: Page) => page.getByRole('region', { name: 'スレッドの一覧' });
const row = (page: Page, name: string) => list(page).getByRole('treeitem', { name: new RegExp(name) });
const bottom = (page: Page) => page.getByRole('navigation', { name: '下のメニュー' });
const header = (page: Page) => page.locator('.thread-header').filter({ visible: true });
const heading = (page: Page, name: string) => header(page).getByRole('heading', { level: 2, name: new RegExp(name) });
const upButton = (page: Page) => page.locator('[data-mobile-back]').filter({ visible: true });
const detail = (page: Page) => page.getByRole('region', { name: '詳細' });
const composer = (page: Page) => page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true });
const plus = (page: Page) => page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true });
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const historyAt = (page: Page) => page.evaluate(() => (history.state as { idx: number }).idx);

/** The two ways back: the button at the top left, and the browser's own (the device's button and swipe). */
const WAYS = [
  ['the button', (page: Page) => upButton(page).tap()],
  // Not awaited inside the page: after a reload the entry before it is loaded anew.
  ['the browser', (page: Page) => page.evaluate(() => { setTimeout(() => history.back()); })],
] as const;

interface Seed { storage?: Record<string, string>; token?: string; viewport?: { width: number; height: number } }

async function phone(browser: Browser, { storage = {}, token, viewport = PHONE }: Seed = {}) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP', permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  await page.addInitScript(([key, entries]) => {
    sessionStorage.setItem('azito_ui_token', key as string);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    for (const [name, value] of Object.entries(entries as Record<string, string>)) {
      if (!localStorage.getItem(name)) localStorage.setItem(name, value);
    }
  }, [token ?? hub.harness.uiToken, storage] as const);
  return { context, page };
}

const savedTabs = (tabs: { id: string }[]): Record<string, string> => ({ 'azito.frame.next.tabs': JSON.stringify({ v: 1, tabs, activeId: tabs[0].id }) });

async function addTab(page: Page, name: string) {
  await plus(page).first().tap();
  await page.getByRole('dialog', { name: 'タブを追加' }).getByRole('button', { name, exact: true }).tap();
}

/** A finger held on the middle of `target`, and what happens before it is lifted. */
async function hold(page: Page, target: Locator, whileHeld: () => Promise<unknown>) {
  const box = (await target.boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 40, y: box.y + box.height / 2 }] });
  await whileHeld();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function action(threadId: number, title: string) {
  await post(`/threads/${threadId}/actions`, {
    requestId: randomUUID(), kind: 'confirm', title, irreversible: false,
    options: [{ id: 'a', label: '進める' }, { id: 'b', label: 'やめる' }], recommended: 'a', detail: '見本の本文', evidence: [{ type: 'reason', text: '見本の理由' }],
  });
}

for (const [way, goBack] of WAYS) {
  test(`goes back the way it came, thread, actions and item, by ${way}`, async ({ browser }) => {
    const title = `順に戻る仕事 ${way}`;
    const { id } = await thread(title);
    await action(id, '順に戻る確認');
    const { context, page } = await phone(browser);
    await page.goto(hub.harness.baseUrl);
    await row(page, title).tap();
    await expect(heading(page, title)).toBeVisible();
    await expect(bottom(page)).toBeHidden();
    await header(page).getByRole('button', { name: 'スレッドのメニュー' }).tap();
    await page.getByRole('dialog', { name: 'スレッドのメニュー' }).getByRole('button', { name: 'このスレッドのアクション' }).tap();
    await expect(page.locator('.mobile-back-bar')).toBeVisible();
    await page.locator('.action-row-title', { hasText: '順に戻る確認' }).tap();
    await expect(detail(page)).toBeVisible();
    await expect(bottom(page)).toBeHidden();

    await goBack(page);
    await expect(detail(page)).toHaveCount(0);
    await goBack(page);
    await expect(heading(page, title)).toBeVisible();
    // One step each: the sheet the actions were asked for from is not in the way.
    await goBack(page);
    await expect(list(page)).toBeVisible();
    await expect(bottom(page)).toBeVisible();

    // "Forward" after "back" shows what was there.
    await page.evaluate(() => history.forward());
    await expect(heading(page, title)).toBeVisible();
    await goBack(page);
    await expect(list(page)).toBeVisible();
    await context.close();
  });

  test(`leads to the list from a thread entered by its address, also after a reload, by ${way}`, async ({ browser }) => {
    const title = `直接開く仕事 ${way}`;
    const { id } = await thread(title);
    const { context, page } = await phone(browser);
    await page.goto('about:blank');
    await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
    await expect(heading(page, title)).toBeVisible();
    // The list is laid under the thread once what the address asked for is done.
    await expect.poll(() => historyAt(page)).toBe(1);
    await page.reload();
    await expect(heading(page, title)).toBeVisible();
    await goBack(page);
    // After a reload the entry before is another document: the app is loaded anew there.
    await expect(list(page)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(new RegExp(`^${hub.harness.baseUrl}/?$`));
    await context.close();
  });

  test(`closes a sheet before it leaves the thread, by ${way === 'the button' ? 'the sheet\'s own "×" and then the button' : way}`, async ({ browser }) => {
    const title = `シートが先の仕事 ${way}`;
    await thread(title);
    const { context, page } = await phone(browser);
    await page.goto(hub.harness.baseUrl);
    await row(page, title).tap();
    await header(page).getByRole('button', { name: 'アクティビティ', exact: true }).tap();
    const sheet = page.getByRole('dialog', { name: 'アクティビティ' });
    await expect(sheet).toBeVisible();
    // The sheet covers the button: its "×" is the way there.
    if (way === 'the button') await sheet.getByRole('button', { name: '閉じる' }).tap();
    else await goBack(page);
    await expect(sheet).toBeHidden();
    await expect(heading(page, title)).toBeVisible();
    await goBack(page);
    await expect(list(page)).toBeVisible();
    await context.close();
  });

  test(`goes back from a file and a diff inside a thread to the conversation, by ${way}`, async ({ browser }) => {
    const title = `ファイルから戻る仕事 ${way}`;
    await thread(title);
    const { context, page } = await phone(browser);
    await page.goto(hub.harness.baseUrl);
    await row(page, title).tap();
    const selected = page.locator('.thread-view .next-tab-select[aria-selected="true"]').filter({ visible: true });
    await addTab(page, '差分');
    await expect(page.locator('.git-diff').filter({ visible: true })).toBeVisible();
    await expect(heading(page, title)).toBeVisible();
    await goBack(page);
    await expect(selected).toHaveText('チャット');
    await goBack(page);
    await expect(list(page)).toBeVisible();
    await context.close();
  });

  test(`keeps what was being written through "back" by ${way}, above the keyboard, and through a wider screen`, async ({ browser }) => {
    const title = `書きかけの仕事 ${way}`;
    await thread(title);
    const { context, page } = await phone(browser);
    await page.goto(hub.harness.baseUrl);
    await row(page, title).tap();
    await composer(page).fill('書きかけの文');
    await composer(page).focus();
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => 420 });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect.poll(async () => { const box = (await composer(page).boundingBox())!; return box.y + box.height; }).toBeLessThanOrEqual(420);
    await expect(heading(page, title)).toBeInViewport();
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => window.innerHeight });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await goBack(page);
    await expect(list(page)).toBeVisible();
    await row(page, title).tap();
    await expect(composer(page)).toHaveValue('書きかけの文');
    await page.setViewportSize({ width: 1280, height: 780 });
    await expect(composer(page)).toHaveValue('書きかけの文');
    await expect(page.locator('[data-mobile-back]')).toHaveCount(0);
    await page.setViewportSize(PHONE);
    await expect(composer(page)).toHaveValue('書きかけの文');
    await expect(heading(page, title)).toBeVisible();
    await context.close();
  });
}

test('closes a tab from the band with "back": back where it was opened from, and the tab gone', async ({ browser }) => {
  const file = path.join(hub.projectDir, 'closed.txt');
  writeFileSync(file, '一行\n');
  const tab = { id: `file:local:${file}`, kind: 'file', title: 'closed.txt', openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } };
  await thread('閉じたあとの仕事');
  const { context, page } = await phone(browser, { storage: savedTabs([tab]) });
  await page.goto(hub.harness.baseUrl);
  await expect(page.locator('.mobile-back-bar')).toContainText('closed.txt');
  // No row of the screen's tabs, only "back".
  await expect(page.getByRole('tablist').filter({ visible: true })).toHaveCount(0);
  await page.locator('.mobile-back-more').tap();
  await page.getByRole('dialog', { name: 'この画面のメニュー' }).getByRole('button', { name: 'タブを閉じる' }).tap();
  await expect(list(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('azito.frame.next.tabs')!.includes('closed.txt'))).toBe(false);
  await context.close();
});

test('stays on the file when told to keep the edit, and goes back once it is to be closed', async ({ browser }) => {
  const file = path.join(hub.projectDir, 'edited.txt');
  writeFileSync(file, '一行\n');
  const tab = { id: `file:local:${file}`, kind: 'file', title: 'edited.txt', openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } };
  const { context, page } = await phone(browser, { storage: savedTabs([tab]) });
  await page.goto(hub.harness.baseUrl);
  const editor = page.locator('.cm-content').filter({ visible: true });
  await editor.tap();
  await page.keyboard.type('書きかけ');
  const choose = async () => {
    await page.locator('.mobile-back-more').tap();
    await page.getByRole('dialog', { name: 'この画面のメニュー' }).getByRole('button', { name: 'タブを閉じる' }).tap();
  };
  const question = page.getByRole('alertdialog');
  await choose();
  await question.getByRole('button', { name: 'キャンセル' }).tap();
  await expect(question).toHaveCount(0);
  await expect(editor).toContainText('書きかけ');
  await expect(list(page)).toBeHidden();

  await choose();
  await question.getByRole('button', { name: '破棄して閉じる' }).tap();
  await expect(list(page)).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('azito.frame.next.tabs')!.includes('edited.txt'))).toBe(false);
  await context.close();
});

test('closes a thread\'s tab from the menu of its heading, and a project\'s from the band with "back"', async ({ browser }) => {
  const title = '見出しから閉じる仕事';
  const { id } = await thread(title);
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  const saved = () => page.evaluate(() => localStorage.getItem('azito.frame.next.tabs') ?? '');
  await row(page, title).tap();
  await expect.poll(saved).toContain(`thread:${id}`);
  await header(page).getByRole('button', { name: 'スレッドのメニュー' }).tap();
  await page.getByRole('dialog', { name: 'スレッドのメニュー' }).getByRole('button', { name: 'タブを閉じる' }).tap();
  await expect(list(page)).toBeVisible();
  await expect.poll(saved).not.toContain(`thread:${id}`);

  await bottom(page).getByRole('button', { name: 'プロジェクト' }).tap();
  await page.getByRole('button').filter({ has: page.getByText('chat', { exact: true }) }).tap();
  await expect(page.locator('.mobile-back-bar')).toBeVisible();
  await expect.poll(saved).toContain('"project"');
  await page.locator('.mobile-back-more').tap();
  await page.getByRole('dialog', { name: 'この画面のメニュー' }).getByRole('button', { name: 'タブを閉じる' }).tap();
  await expect.poll(saved).not.toContain('"project"');
  await expect(page).toHaveURL(/\/projects$/);
  await context.close();
});

test('has a title, search and two folding parts over the list, and no "⋯" on its rows', async ({ browser }) => {
  await thread('一覧の形の仕事');
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  await expect(list(page).getByRole('heading', { level: 2, name: 'スレッド' })).toBeVisible();
  await expect(row(page, '一覧の形の仕事')).toBeVisible();
  await expect(list(page).locator('.thread-row-more')).toHaveCount(0);
  const search = list(page).getByRole('button', { name: '検索' });
  await search.tap();
  await expect(page.getByRole('dialog', { name: /検索/ })).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(list(page)).toBeVisible();

  const threads = list(page).getByRole('button', { name: 'スレッド', exact: true });
  const automations = list(page).getByRole('button', { name: 'オートメーション', exact: true });
  for (const target of [search, threads, automations, list(page).getByRole('button', { name: 'オートメーションを追加' })]) {
    const box = (await target.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43.5);
  }
  await threads.tap();
  await expect(row(page, '一覧の形の仕事')).toHaveCount(0);
  await page.reload();
  await expect(threads).toHaveAttribute('aria-expanded', 'false');
  await threads.tap();
  await expect(row(page, '一覧の形の仕事')).toBeVisible();

  // The menu of a row: a long press, and a button that is seen once the keyboard reaches it.
  await hold(page, row(page, '一覧の形の仕事'), () => page.waitForTimeout(700));
  await expect(page.getByRole('dialog', { name: '一覧の形の仕事' })).toBeVisible();
  // "Back" closes the sheet: its entry is in the history once the sheet is up.
  await expect.poll(() => page.evaluate(() => 'closesOnBack' in ((history.state as { usr?: object }).usr ?? {}))).toBe(true);
  await page.evaluate(() => history.back());
  await expect(page.getByRole('dialog', { name: '一覧の形の仕事' })).toBeHidden();
  const more = row(page, '一覧の形の仕事').getByRole('button', { name: '一覧の形の仕事 のメニュー' });
  expect((await more.boundingBox())!.width).toBeLessThanOrEqual(1);
  await row(page, '一覧の形の仕事').focus();
  await page.keyboard.press('Tab');
  await expect(more).toBeFocused();
  expect((await more.boundingBox())!.width).toBeGreaterThanOrEqual(43.5);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: '一覧の形の仕事' })).toBeVisible();
  // "Back" closes the sheet: its entry is in the history once the sheet is up.
  await expect.poll(() => page.evaluate(() => 'closesOnBack' in ((history.state as { usr?: object }).usr ?? {}))).toBe(true);
  await page.evaluate(() => history.back());
  await expect(page.getByRole('dialog', { name: '一覧の形の仕事' })).toBeHidden();

  await list(page).getByRole('button', { name: 'オートメーションを追加' }).tap();
  await expect(list(page)).toBeHidden();
  await upButton(page).tap();
  await expect(list(page)).toBeVisible();

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 640 });
    expect(await overflows(page)).toBe(false);
  }
  await context.close();
});

test('opens only what was pressed although a row arrives above it before the finger is lifted', async ({ browser }) => {
  await thread('押す先の仕事');
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  // A press held for real would be a long one: the events are sent by themselves. The rows hold still under it.
  const pressed = row(page, '押す先の仕事');
  const before = (await pressed.boundingBox())!;
  await pressed.dispatchEvent('pointerdown', { pointerId: 1, isPrimary: true, pointerType: 'touch' });
  await thread('割り込んだ仕事');
  await page.waitForTimeout(2_500);
  expect((await pressed.boundingBox())!.y).toBe(before.y);
  await pressed.dispatchEvent('click');
  await expect(heading(page, '押す先の仕事')).toBeVisible();
  await context.close();
});

test('offers no "+" for automations to a device that only reads', async ({ browser }) => {
  const { token } = await post<{ token: string }>('/clients', { name: '閲覧の端末', kind: 'mobile', scope: 'read' });
  const { context, page } = await phone(browser, { token });
  await page.goto(hub.harness.baseUrl);
  await expect(list(page).getByRole('heading', { level: 2, name: 'スレッド' })).toBeVisible();
  await expect(list(page).getByRole('button', { name: 'オートメーションを追加' })).toHaveCount(0);
  await expect(bottom(page).getByRole('button', { name: '新規' })).toHaveCount(0);
  await context.close();
});

/** Twenty windows that ended and were not seen. */
const ended = (count: number) => JSON.stringify(Array.from({ length: count }, (_, i) => ({
  serverName: 'local', target: `past:${i + 1}`, label: `終わった窓 ${i + 1}`, finishedAt: Date.now() - i * 1000,
})));

test('keeps the active windows under the list, open, within half of it, and folded once they were', async ({ browser }) => {
  for (let i = 1; i <= 12; i++) await thread(`窓の下の仕事 ${i}`);
  const { context, page } = await phone(browser, { storage: { 'active-windows-finished': ended(20) } });
  await page.goto(hub.harness.baseUrl);
  const pinned = list(page).locator('.aw-pinned');
  const title = pinned.getByRole('button', { name: /アクティブウィンドウ/ });
  await expect(title).toHaveAttribute('aria-expanded', 'true');
  const [whole, own] = [(await list(page).boundingBox())!, (await pinned.boundingBox())!];
  expect(own.height).toBeLessThanOrEqual(whole.height / 2 + 1);
  expect(Math.abs(own.y + own.height - (whole.y + whole.height))).toBeLessThanOrEqual(1);
  expect(await pinned.locator('.aw-history-row').first().evaluate((element) => {
    const scroller = element.parentElement!.parentElement!;
    scroller.scrollTop = 100;
    return scroller.scrollTop;
  })).toBe(100);
  await expect(row(page, '窓の下の仕事 12')).toBeInViewport();
  const toast = page.getByText('リンクをコピーしました');
  await hold(page, row(page, '窓の下の仕事 12'), () => page.waitForTimeout(700));
  await page.getByRole('button', { name: 'リンクをコピー' }).tap();
  await expect(toast).toBeVisible();
  await expect.poll(async () => { const box = (await toast.boundingBox())!; return box.y + box.height <= own.y; }).toBe(true);

  await title.tap();
  await expect(title).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(title).toHaveAttribute('aria-expanded', 'false');
  // Not in the menu's sheet any more.
  await bottom(page).getByRole('button', { name: 'メニュー' }).tap();
  await expect(page.getByRole('dialog', { name: 'メニュー' }).getByRole('button', { name: /アクティブウィンドウ/ })).toHaveCount(0);
  await context.close();
});

test('keeps an edit and how far a file was scrolled, in a tab no longer drawn', async ({ browser }) => {
  const tabs = Array.from({ length: 5 }, (_, i) => {
    const file = path.join(hub.projectDir, `kept-${i}.txt`);
    writeFileSync(file, Array.from({ length: 300 }, (_, n) => `${i}: ${n} 行目`).join('\n'));
    return { id: `file:local:${file}`, kind: 'file', title: `kept-${i}.txt`, openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } };
  });
  const { context, page } = await phone(browser, { storage: savedTabs(tabs) });
  await page.goto(hub.harness.baseUrl);
  const editor = page.locator('.cm-content').filter({ visible: true });
  const scroller = page.locator('.cm-scroller').filter({ visible: true });
  await editor.tap();
  await page.keyboard.type('書きかけ');
  await scroller.evaluate((element) => { element.scrollTop = 1200; });
  const at = await scroller.evaluate((element) => element.scrollTop);
  expect(at).toBeGreaterThan(600);

  await page.setViewportSize({ width: 1280, height: 800 });
  for (const tab of tabs.slice(1)) await page.getByRole('tab', { name: tab.title, exact: true }).click();
  await page.setViewportSize(PHONE);
  const first = page.locator('.next-tab-panel').first();
  await expect.poll(() => first.evaluate((element) => (element as HTMLElement).style.contentVisibility)).toBe('hidden');
  // "Back" through the four opened after it.
  for (let i = 3; i >= 0; i--) {
    await page.evaluate(() => history.back());
    await expect(page.locator('.mobile-back-bar')).toContainText(`kept-${i}.txt`);
  }
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(at);
  await scroller.evaluate((element) => { element.scrollTop = 0; });
  await expect(editor).toContainText('書きかけ');
  await context.close();
});

/** What thirty tabs cost on the list of a phone: requests and script time over ten idle seconds, the page and its memory. */
async function cost(page: Page, label: string, ways: { open: () => Promise<unknown>; toList: () => Promise<unknown> }): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const script = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'ScriptDuration')!.value;
  const requests: string[] = [];
  const count = (request: { url: () => string }) => { if (request.url().includes('/api/')) requests.push(new URL(request.url()).pathname.replace(/\d+/g, 'N')); };
  await page.waitForTimeout(3_000);
  page.on('request', count);
  const before = await script();
  await page.waitForTimeout(10_000);
  const spent = (await script()) - before;
  page.off('request', count);
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  const nodes = await page.evaluate(() => document.getElementsByTagName('*').length);
  const topPanels = page.locator('.next-frame-content > .next-tab-split > .next-tab-panels > .next-tab-panel');
  const panels = await topPanels.count();
  const drawn = await topPanels.evaluateAll((elements) => elements.filter((element) => (element as HTMLElement).style.contentVisibility !== 'hidden').length);
  expect(drawn).toBeLessThanOrEqual(3);
  // From the row pressed to the item, and from "‹" to the list.
  const times: string[] = [];
  for (let i = 0; i < 3; i++) {
    await ways.open();
    await expect(list(page)).toBeHidden();
    const started = Date.now();
    await ways.toList();
    await expect(list(page)).toBeVisible();
    times.push(`${Date.now() - started}`);
  }
  const byPath = Object.entries(requests.reduce<Record<string, number>>((sum, url) => ({ ...sum, [url]: (sum[url] ?? 0) + 1 }), {}));
  console.log(`${label}: ${panels} panels kept (${drawn} drawn), ${requests.length} requests/10s ${JSON.stringify(byPath)}, script ${Math.round(spent * 1000)} ms/10s, ${nodes} elements, heap ${(usedSize / 1048576).toFixed(1)} MB, list in ${times.join('/')} ms`);
}

for (const count of [1, 30]) {
  test(`costs of ${count} of thirty threads opened one after another from the list`, async ({ browser }) => {
    test.setTimeout(240_000);
    await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
    // Thirty rows in the list either way: only the number of tabs differs.
    const titles = Array.from({ length: 30 }, (_, i) => `測る仕事 ${count}-${String(i + 1).padStart(2, '0')}`);
    for (const [i, title] of titles.entries()) {
      const { id } = await thread(title);
      // Two of them with a conversation that has answered (no more processes than that at once).
      if (i < 2) {
        const session = await post<{ id: number }>('/sessions', { projectId: hub.projectId, serverName: 'local', taskId: id });
        await post(`/sessions/${session.id}/turns`, { id: randomUUID(), text: 'こんにちは' });
      }
    }
    const { context, page } = await phone(browser);
    await page.goto(hub.harness.baseUrl);
    for (const title of titles.slice(-count)) {
      await row(page, `${title}(?!\\d)`).tap();
      await expect(heading(page, title)).toBeVisible();
      await upButton(page).tap();
      await expect(list(page)).toBeVisible();
    }
    await cost(page, `${count} threads`, { open: () => page.goForward(), toList: () => upButton(page).tap() });
    await context.close();
  });

  test(`costs of ${count} files opened one after another`, async ({ browser }) => {
    test.setTimeout(240_000);
    const tabs = Array.from({ length: count }, (_, i) => {
      const file = path.join(hub.projectDir, `many-${i}.ts`);
      writeFileSync(file, Array.from({ length: 300 }, (_, n) => `export const value${n} = ${n}; // ${i}`).join('\n'));
      return { id: `file:local:${file}`, kind: 'file', title: `many-${i}.ts`, openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } };
    });
    const { context, page } = await phone(browser, { storage: savedTabs(tabs) });
    await page.goto(hub.harness.baseUrl);
    await expect(page.locator('.cm-content').filter({ visible: true })).toBeVisible();
    // Each is brought to the front in the row of a wide screen, which a phone turned on its side or unfolded has.
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const tab of tabs) {
      await page.getByRole('tab', { name: tab.title, exact: true }).click();
      await expect(page.locator('.cm-content').filter({ visible: true })).toContainText(`// ${tabs.indexOf(tab)}`);
    }
    await page.setViewportSize(PHONE);
    // Every file opened is a step back: the list is reached by the bottom menu.
    const toList = () => bottom(page).getByRole('button', { name: /^スレッド/ }).tap();
    await toList();
    await expect(list(page)).toBeVisible();
    await cost(page, `${count} files`, { open: () => page.goBack(), toList });
    await context.close();
  });
}
