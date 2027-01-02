// The phone's frame and list of the new screen: "back" by the button at the top left and by the browser (which a swipe is),
// the list's parts, the active windows under it, and what is given up to the height of a thread and of an item.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Locator, type Page, type Route } from '@playwright/test';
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
  await expect(list(page)).toBeVisible();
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
  // Nothing is at work: the band is one row, and what ended is behind it.
  const ended20 = pinned.getByRole('button', { name: '終わったウィンドウ（20）' });
  await expect(ended20).toHaveAttribute('aria-expanded', 'false');
  await expect(pinned.locator('.aw-history-row')).toHaveCount(0);
  expect((await pinned.boundingBox())!.height).toBeLessThan(80);
  await ended20.tap();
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

  // Not in the menu's sheet any more.
  await bottom(page).getByRole('button', { name: 'メニュー' }).tap();
  await expect(page.getByRole('dialog', { name: 'メニュー' }).getByRole('button', { name: /アクティブウィンドウ/ })).toHaveCount(0);
  await context.close();
});

test('keeps what waits in sight under the list, folded once it was, and what ended behind its own row', async ({ browser }) => {
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  const session = await post<{ id: number }>('/sessions', { projectId: hub.projectId, serverName: 'local' });
  await post(`/sessions/${session.id}/turns`, { id: randomUUID(), text: 'permit:ls 帯に残る会話' });
  const { context, page } = await phone(browser, { storage: { 'active-windows-finished': ended(3) } });
  await page.goto(hub.harness.baseUrl);
  const pinned = list(page).locator('.aw-pinned');
  const title = pinned.getByRole('button', { name: /^アクティブウィンドウ/ });
  await expect(title).toHaveAttribute('aria-expanded', 'true');
  await expect(pinned.getByRole('button', { name: /帯に残る会話/ })).toBeVisible();
  await expect(pinned.getByText('終わった窓 1')).toHaveCount(0);
  await pinned.getByRole('button', { name: '終わったウィンドウ（3）' }).tap();
  await expect(pinned.getByText('終わった窓 1')).toBeVisible();
  await title.tap();
  await page.reload();
  await expect(title).toHaveAttribute('aria-expanded', 'false');
  await context.close();
  // Refused, so that it waits no longer and the process ends.
  await post(`/sessions/${session.id}/interrupt`, {}).catch(() => {});
});

/** "No bottom menu" is never without a way back: one of the two is there to be pressed. */
const expectWayOut = (page: Page, what: string) => expect.poll(async () => await bottom(page).isVisible() || await upButton(page).first().isVisible(), { message: what }).toBe(true);

const STATES = ['loading', 'failed', 'empty', 'shown'] as const;

test('has the bottom menu or a "‹" on every screen that hides the menu, loading, failed, empty and shown', async ({ browser }) => {
  test.setTimeout(240_000);
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  const { id } = await thread('出口の仕事');
  const session = await post<{ id: number }>('/sessions', { projectId: hub.projectId, serverName: 'local', taskId: id });
  const screens = [
    { name: 'thread', tab: { id: `thread:${id}`, kind: 'thread', data: { threadId: id } }, read: new RegExp(`/api/threads/${id}$`), none: null },
    { name: 'chat', tab: { id: `chat:${session.id}`, kind: 'chat', data: { projectId: hub.projectId, sessionId: session.id } }, read: new RegExp(`/api/sessions/${session.id}$`), none: null },
    { name: 'actions', tab: { id: 'actions', kind: 'actions', data: {} }, read: /\/api\/waiting-items$/, none: { items: [], total: 0, unavailable: [] } },
    { name: 'actions of a thread', tab: { id: `actions:${id}`, kind: 'actions', data: { threadId: id } }, read: /\/api\/waiting-items$/, none: { items: [], total: 0, unavailable: [] } },
  ];
  for (const screen of screens) {
    for (const state of STATES) {
      const { context, page } = await phone(browser, { storage: savedTabs([{ title: null, openerId: null, ...screen.tab }]) });
      if (state === 'loading') await page.route(screen.read, () => new Promise(() => {}));
      if (state === 'failed') await page.route(screen.read, (route) => route.fulfill({ status: 500, json: { error: '失敗の見本' } }));
      if (state === 'empty' && screen.none) await page.route(screen.read, (route) => route.fulfill({ json: screen.none }));
      await page.goto(hub.harness.baseUrl);
      await expect(page.locator('.next-frame-content .next-tab-panel').first()).toBeVisible();
      await page.waitForTimeout(500);
      await expectWayOut(page, `${screen.name}, ${state}`);
      await context.close();
    }
  }
});

test('has a way back after a reload over an item, whether the list is read, slow or not to be had', async ({ browser }) => {
  test.setTimeout(120_000);
  const { id } = await thread('読み直しの仕事');
  await action(id, '読み直しの確認');
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  await bottom(page).getByRole('button', { name: /^アクション/ }).tap();
  await page.locator('.action-row-title', { hasText: '読み直しの確認' }).tap();
  await expect(detail(page)).toBeVisible();
  await expect(bottom(page)).toBeHidden();
  for (const [what, handle] of [
    ['slow', () => new Promise<void>(() => {})],
    ['not to be had', (route: Route) => route.fulfill({ status: 500, json: { error: '失敗の見本' } })],
  ] as const) {
    await page.route(/\/api\/waiting-items/, handle);
    await page.reload();
    await expect(page.locator('.actions-tab')).toBeVisible();
    await page.waitForTimeout(1_000);
    await expectWayOut(page, what);
    await page.unroute(/\/api\/waiting-items/);
  }
  await page.reload();
  await expect(detail(page)).toBeVisible();
  await expectWayOut(page, 'read again');
  await context.close();
});

test('keeps "‹" at the top of a long item, with the way to its thread', async ({ browser }) => {
  const title = '長い詳細の仕事';
  const { id } = await thread(title);
  await post(`/threads/${id}/actions`, {
    requestId: randomUUID(), kind: 'confirm', title: '長い確認', irreversible: false, options: [{ id: 'a', label: '進める' }, { id: 'b', label: 'やめる' }], recommended: 'a',
    detail: Array.from({ length: 30 }, (_, n) => `見本の段落 ${n + 1}。読むのに送る長さにします。`).join('\n\n'), evidence: [{ type: 'reason', text: '見本の理由' }],
  });
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  await bottom(page).getByRole('button', { name: /^アクション/ }).tap();
  await page.locator('.action-row-title', { hasText: '長い確認' }).tap();
  const up = detail(page).getByRole('button', { name: '戻る', exact: true });
  const at = (await up.boundingBox())!;
  await detail(page).evaluate((element) => { element.scrollTop = 600; });
  expect(await detail(page).evaluate((element) => element.scrollTop)).toBeGreaterThan(300);
  expect((await up.boundingBox())!.y).toBe(at.y);
  const open = detail(page).getByRole('button', { name: 'スレッドを開く' });
  await expect(open).toBeInViewport();
  expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await open.tap();
  await expect(heading(page, title)).toBeVisible();
  await upButton(page).tap();
  await expect(detail(page)).toBeVisible();
  await context.close();
});

test('keeps a conversation at its end or where it was read to, in a tab not seen since', async ({ browser }) => {
  test.setTimeout(120_000);
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  const talk = async (title: string) => {
    const { id } = await thread(title);
    const session = await post<{ id: number }>('/sessions', { projectId: hub.projectId, serverName: 'local', taskId: id });
    const say = async (text: string) => {
      await post(`/sessions/${session.id}/turns`, { id: randomUUID(), text });
      await expect.poll(async () => (await hub.harness.api<{ session: { activity: string } }>(`/sessions/${session.id}`)).session.activity, { timeout: 30_000 }).toBe('idle');
    };
    for (let i = 1; i <= 8; i++) await say(`${title} の ${i} 回目\n\n二行目\n\n三行目`);
    return say;
  };
  const say = await talk('末尾の会話');
  await talk('途中の会話');
  for (const title of ['ほかの仕事 1', 'ほかの仕事 2', 'ほかの仕事 3']) await thread(title);
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  const log = page.locator('.transcript-scroll').filter({ visible: true });
  const visit = async (title: string) => {
    await row(page, title).tap();
    await expect(heading(page, title)).toBeVisible();
  };
  const leave = async () => {
    await upButton(page).tap();
    await expect(list(page)).toBeVisible();
  };
  await visit('末尾の会話');
  await expect(page.getByText('末尾の会話 の 8 回目').filter({ visible: true })).toBeInViewport();
  await leave();
  await visit('途中の会話');
  await expect(page.getByText('途中の会話 の 8 回目').filter({ visible: true })).toBeInViewport();
  await log.evaluate((element) => { element.scrollTop = 200; });
  await page.waitForTimeout(300);
  const readTo = await log.evaluate((element) => element.scrollTop);
  await leave();
  for (const title of ['ほかの仕事 1', 'ほかの仕事 2', 'ほかの仕事 3']) { await visit(title); await leave(); }
  await say('見ていない間に届いた発言');
  await visit('末尾の会話');
  await expect(page.getByText('見ていない間に届いた発言').filter({ visible: true }).first()).toBeInViewport();
  await leave();
  await visit('途中の会話');
  await expect.poll(() => log.evaluate((element) => element.scrollTop)).toBe(readTo);
  await context.close();
});

test('draws a terminal and a search\'s match again where they were, in a tab not seen since', async ({ browser }) => {
  test.setTimeout(120_000);
  const agent = await hub.harness.startFakeAgent('next-mobile-shape', 'keys', { supervised: false });
  const { id: windowId } = await post<{ id: number }>(`/projects/${hub.projectId}/windows`, { server_name: 'local', tmux_target: agent.target, label: '描き直す端末', window_type: 'terminal' });
  const files = Array.from({ length: 5 }, (_, i) => {
    const file = path.join(hub.projectDir, `search-${i}.txt`);
    writeFileSync(file, Array.from({ length: 300 }, (_, n) => (n === 200 ? 'ここだけの目印' : `${i}: ${n} 行目`)).join('\n'));
    return { id: `file:local:${file}`, kind: 'file', title: `search-${i}.txt`, openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } };
  });
  const { context, page } = await phone(browser, { storage: savedTabs(files) });
  await page.goto(`${hub.harness.baseUrl}/?server=local&windowId=${windowId}`);
  const screen = page.locator('.xterm-screen').filter({ visible: true });
  await expect(screen).toBeVisible();
  const size = (await screen.boundingBox())!;

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('tab', { name: 'search-0.txt', exact: true }).click();
  await page.locator('.cm-content').filter({ visible: true }).click();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('目印');
  await page.getByRole('button', { name: 'next', exact: true }).click();
  const match = page.locator('.cm-searchMatch-selected').filter({ visible: true });
  await expect(match).toBeInViewport();
  const scroller = page.locator('.cm-scroller').filter({ visible: true });
  const readTo = await scroller.evaluate((element) => element.scrollTop);
  expect(readTo).toBeGreaterThan(600);
  for (const tab of files.slice(1)) await page.getByRole('tab', { name: tab.title, exact: true }).click();
  await page.setViewportSize(PHONE);

  for (let i = 3; i >= 0; i--) {
    await page.evaluate(() => history.back());
    await expect(page.locator('.mobile-back-bar')).toContainText(`search-${i}.txt`);
  }
  // The place and the match are what they were (the box is lower on a phone than where it was searched).
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(readTo);
  await expect(match).toHaveText('目印');
  await page.evaluate(() => history.back());
  await expect(screen).toBeVisible();
  await expect.poll(async () => (await screen.boundingBox())!.height).toBeGreaterThan(size.height - 40);
  await expect.poll(async () => (await screen.boundingBox())!.width).toBeGreaterThan(size.width - 20);
  await context.close();
  await hub.harness.deleteWindow(windowId);
});

test('goes to the list when a thread is closed from a tab inside it, and shows no closed or unchosen tab afterwards', async ({ browser }) => {
  for (const title of ['先に開いた仕事', '差分から片付ける仕事']) await thread(title);
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  await row(page, '先に開いた仕事').tap();
  await expect(heading(page, '先に開いた仕事')).toBeVisible();
  await upButton(page).tap();
  await row(page, '差分から片付ける仕事').tap();
  await expect(heading(page, '差分から片付ける仕事')).toBeVisible();
  await addTab(page, '差分');
  await expect(page.locator('.git-diff').filter({ visible: true })).toBeVisible();
  await header(page).getByRole('button', { name: 'スレッドのメニュー' }).tap();
  await page.getByRole('dialog', { name: 'スレッドのメニュー' }).getByRole('button', { name: 'タブを閉じる' }).tap();
  await expect(list(page)).toBeVisible();
  // Nothing else comes up by itself.
  await page.waitForTimeout(3_000);
  await expect(list(page)).toBeVisible();
  // "Back" goes by what was chosen before, never by what was closed; "forward" comes to the list again.
  await page.evaluate(() => history.back());
  await page.waitForTimeout(800);
  await expect(heading(page, '差分から片付ける仕事')).toHaveCount(0);
  await expect(heading(page, '先に開いた仕事')).toBeVisible();
  await page.evaluate(() => history.forward());
  await expect(list(page)).toBeVisible();
  await expect(heading(page, '差分から片付ける仕事')).toHaveCount(0);
  await context.close();
});

test('keeps how far an item was read through "スレッドを開く" and "‹"', async ({ browser }) => {
  const { id } = await thread('読んだ位置の仕事');
  await post(`/threads/${id}/actions`, {
    requestId: randomUUID(), kind: 'confirm', title: '位置の確認', irreversible: false, options: [{ id: 'a', label: '進める' }, { id: 'b', label: 'やめる' }], recommended: 'a',
    detail: Array.from({ length: 30 }, (_, n) => `見本の段落 ${n + 1}。読むのに送る長さにします。`).join('\n\n'), evidence: [{ type: 'reason', text: '見本の理由' }],
  });
  const { context, page } = await phone(browser);
  await page.goto(hub.harness.baseUrl);
  await bottom(page).getByRole('button', { name: /^アクション/ }).tap();
  await page.locator('.action-row-title', { hasText: '位置の確認' }).tap();
  await expect(detail(page).getByText('見本の段落 30')).toBeAttached();
  await detail(page).evaluate((element) => { element.scrollTop = 600; });
  await page.waitForTimeout(200);
  for (const back of [() => upButton(page).tap(), () => page.evaluate(() => history.back())]) {
    await detail(page).getByRole('button', { name: 'スレッドを開く' }).tap();
    await expect(heading(page, '読んだ位置の仕事')).toBeVisible();
    await back();
    await expect(detail(page)).toBeVisible();
    await page.waitForTimeout(600);
    expect(await detail(page).evaluate((element) => element.scrollTop)).toBe(600);
  }
  await context.close();
});

test('keeps an edit and how far a file was scrolled, in a tab not seen since', async ({ browser }) => {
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
  console.log(`${label}: ${panels} panels kept, ${requests.length} requests/10s ${JSON.stringify(byPath)}, script ${Math.round(spent * 1000)} ms/10s, ${nodes} elements, heap ${(usedSize / 1048576).toFixed(1)} MB, list in ${times.join('/')} ms`);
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
