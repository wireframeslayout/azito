// The new screen inside a thread on a phone: the rows above a conversation, what "back" goes through, writing above the
// keyboard, answering a permission, the tabs inside at 390px, 320px and on the side; and "back" on a wide screen.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

const PHONE = { width: 390, height: 780 };
const ABOVE_KEYBOARD = 420;

let hub: ChatHub;
test.beforeAll(async () => {
  hub = await startChatHub();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: hub.projectDir });
  const lines = (word: string) => Array.from({ length: 40 }, (_, i) => `${word} ${i} ${'long '.repeat(30)}`).join('\n') + '\n';
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(hub.projectDir, 'memo.txt'), lines('a'));
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  writeFileSync(path.join(hub.projectDir, 'memo.txt'), lines('b'));
});
test.afterAll(async () => { await hub.stop(); });

const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
const thread = (title: string) => post<{ id: number }>('/threads', { title, projectId: hub.projectId });
const trust = () => post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
const bottom = (page: Page) => page.getByRole('navigation', { name: '下のメニュー' });
const list = (page: Page) => page.getByRole('region', { name: 'スレッドの一覧' });
const row = (page: Page, name: string) => list(page).getByRole('treeitem', { name: new RegExp(name) });
const header = (page: Page) => page.locator('.thread-header').filter({ visible: true });
const plus = (page: Page) => page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true });
const composer = (page: Page) => page.locator('.thread-textarea').filter({ visible: true });
const send = (page: Page) => page.getByRole('button', { name: /^送信/ }).filter({ visible: true });
const done = (page: Page) => page.getByText('done', { exact: true }).filter({ visible: true });
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const menuItem = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name: 'スレッドのメニュー' }).getByRole('button', { name });
const back = (page: Page) => page.evaluate(() => history.back());
const forward = (page: Page) => page.evaluate(() => history.forward());
/** What is in front: the list, or the selected tab inside the thread (the conversation where that has no row). */
const seen = (page: Page) => page.evaluate(() => {
  const visible = (element: Element) => (element as HTMLElement).checkVisibility({ visibilityProperty: true });
  if (document.querySelector('.next-mobile-list.is-shown')) return 'list';
  const tab = [...document.querySelectorAll('.thread-view .next-tab-select[aria-selected="true"]')].find(visible);
  return tab?.textContent ?? 'conversation';
});
const shot = async (page: Page, name: string) => {
  if (!process.env.SHOTS_DIR) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

const LIGHT = JSON.stringify({ version: 1, global: { presetId: 'custom', name: 'light', palette: { background: '#ffffff', foreground: '#1f2328' }, background: { scope: 'app' } }, customThemes: {}, projectOverrides: {} });

async function signedIn(page: Page, theme?: string) {
  await page.addInitScript(([token, saved]) => {
    sessionStorage.setItem('azito_ui_token', token!);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    if (saved) localStorage.setItem('azito-terminal-theme', saved);
  }, [hub.harness.uiToken, theme ?? null]);
}

async function phone(browser: Browser, theme?: string, viewport = PHONE) {
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await signedIn(page, theme);
  return { context, page };
}

const keyboard = (page: Page, open: boolean) => page.evaluate((height) => {
  Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => height });
  window.visualViewport!.dispatchEvent(new Event('resize'));
}, open ? ABOVE_KEYBOARD : page.viewportSize()!.height);

const bottomOf = async (locator: ReturnType<Page['locator']>) => {
  const box = (await locator.boundingBox())!;
  return box.y + box.height;
};

/** The height of the conversation's text, which is to keep its share of the screen. */
const logHeight = async (page: Page) => (await page.locator('.transcript-scroll').filter({ visible: true }).boundingBox())!.height;

async function addTab(page: Page, name: string) {
  await plus(page).first().tap();
  await page.getByRole('dialog', { name: 'タブを追加' }).getByRole('button', { name, exact: true }).tap();
}

for (const [look, theme] of [['dark', undefined], ['light', LIGHT]] as const) {
  test(`writes, answers and goes back to the list on a phone (${look})`, async ({ browser }) => {
    test.setTimeout(180_000);
    await trust();
    const title = `${look}の仕事`;
    await thread(title);
    const { context, page } = await phone(browser, theme);
    await page.goto(hub.harness.baseUrl);
    await row(page, title).tap();

    await page.getByRole('combobox', { name: '許可' }).selectOption({ label: '確認する' });
    await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill('こんにちは、狭い画面で一行に二十文字より多く読めることを確かめます');
    await page.getByRole('button', { name: '開始' }).tap();
    await expect(done(page)).toHaveCount(1);

    // The thread's heading and the row of the tabs inside, with "+" at its end; no bottom menu.
    await expect(header(page).getByRole('button', { name: 'タブを追加' })).toHaveCount(0);
    await expect(page.locator('.thread-view .next-tabbar').filter({ visible: true }).getByRole('button', { name: 'タブを追加' })).toBeVisible();
    await expect(page.locator('.chat-header').filter({ visible: true })).toHaveCount(0);
    await expect(page.getByRole('tablist').filter({ visible: true })).toHaveCount(1);
    await expect(bottom(page)).toBeHidden();
    const bubble = page.locator('.thread-bubble').filter({ visible: true }).first();
    expect(await bubble.evaluate((element) => parseFloat(getComputedStyle(element.querySelector('.md-content') ?? element).fontSize))).toBeGreaterThanOrEqual(15);
    await header(page).getByRole('button', { name: 'スレッドのメニュー' }).tap();
    await expect(menuItem(page, '設定')).toBeVisible();
    await back(page);
    await expect(menuItem(page, '設定')).toHaveCount(0);

    // What is written and the button that sends it are above the keyboard.
    await composer(page).tap();
    await composer(page).fill('permit:ls');
    await keyboard(page, true);
    await expect(bottom(page)).toBeHidden();
    await expect.poll(() => bottomOf(composer(page))).toBeLessThanOrEqual(ABOVE_KEYBOARD);
    await expect.poll(() => bottomOf(send(page))).toBeLessThanOrEqual(ABOVE_KEYBOARD);
    await shot(page, `${look}-390-keyboard`);
    await send(page).tap();
    await keyboard(page, false);
    const allow = page.getByRole('button', { name: '1 回だけ' });
    await expect(allow).toBeVisible();
    for (const button of [allow, page.getByRole('button', { name: '断る' })]) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await overflows(page)).toBe(false);
    await shot(page, `${look}-390-permission`);
    await allow.tap();
    await expect(page.getByText('answered: allow').filter({ visible: true })).toHaveCount(1);
    await shot(page, `${look}-390-conversation`);

    for (const viewport of [{ width: 320, height: 640 }, { width: 667, height: 375 }]) {
      await page.setViewportSize(viewport);
      await expect(send(page)).toBeInViewport({ ratio: 1 });
      expect(await overflows(page)).toBe(false);
      await shot(page, `${look}-${viewport.width}-conversation`);
    }
    // On its side the conversation keeps half of the height.
    expect(await logHeight(page)).toBeGreaterThanOrEqual(375 / 2);
    await page.setViewportSize(PHONE);

    // A press begun on one button of the heading is not taken by another.
    await header(page).getByRole('button', { name: 'アクティビティ', exact: true }).dispatchEvent('pointerdown', { pointerId: 7, isPrimary: true });
    await header(page).getByRole('button', { name: 'スレッドのメニュー' }).dispatchEvent('click');
    await expect(page.getByRole('dialog', { name: 'スレッドのメニュー' })).toBeHidden();

    await addTab(page, 'ファイル');
    await page.locator('.files-list .row-hover', { hasText: 'memo.txt' }).filter({ visible: true }).tap();
    await expect(page.locator('.cm-content').filter({ visible: true })).toContainText('b 0');
    await expect.poll(() => overflows(page)).toBe(false);
    await shot(page, `${look}-390-files`);
    await addTab(page, 'Git');
    const changed = page.locator('.git-body').filter({ visible: true }).getByRole('button', { name: 'memo.txt' });
    await expect(changed).toBeVisible();
    await shot(page, `${look}-390-git`);
    await changed.tap();
    await expect(page.locator('.git-diff').filter({ visible: true })).toContainText('b 0');
    await expect.poll(() => overflows(page)).toBe(false);
    // A long line scrolls inside its hunk, the screen does not.
    const hunk = page.locator('.git-diff .diff-hunk').filter({ visible: true }).first();
    expect(await hunk.evaluate((element) => { element.scrollLeft = 200; return element.scrollLeft; })).toBe(200);
    await hunk.evaluate((element) => { element.scrollLeft = 0; });
    await shot(page, `${look}-390-diff`);

    // Each "back" changes what is seen, down to the list.
    const steps = [await seen(page)];
    for (let i = 0; i < 8 && steps.at(-1) !== 'list'; i++) {
      await back(page);
      await expect.poll(() => seen(page)).not.toBe(steps.at(-1));
      steps.push(await seen(page));
    }
    expect(steps.at(-1)).toBe('list');
    expect(steps).toHaveLength(5);
    await forward(page);
    await expect.poll(() => seen(page)).not.toBe('list');

    await page.getByRole('button', { name: 'アクティビティ', exact: true }).filter({ visible: true }).tap();
    await expect(page.locator('[data-section="references"]').filter({ visible: true })).toBeVisible();
    expect(await overflows(page)).toBe(false);
    await shot(page, `${look}-390-activity`);
    await page.locator('[data-section="references"]').filter({ visible: true }).getByRole('button', { name: 'すべて表示' }).tap();
    await expect(page.locator('.references-tab').filter({ visible: true })).toBeVisible();
    expect(await overflows(page)).toBe(false);
    await shot(page, `${look}-390-references`);
    await addTab(page, 'ターミナル');
    await page.getByRole('dialog').getByRole('button', { name: '作成して追加' }).tap();
    await expect(page.locator('.xterm-screen').filter({ visible: true })).toBeVisible();
    expect(await overflows(page)).toBe(false);
    await shot(page, `${look}-390-terminal`);
    await context.close();
  });
}

test('goes back and forward through the tabs on a wide screen, and adds one entry to leave for a whole page', async ({ page }) => {
  await signedIn(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await thread('広い画面のひとつめ');
  await thread('広い画面のふたつめ');
  await page.goto(hub.harness.baseUrl);
  const sidebar = page.getByRole('complementary');
  const selected = (name: string) => expect(page.getByRole('tab', { name: new RegExp(name) })).toHaveAttribute('aria-selected', 'true');
  const length = () => page.evaluate(() => (history.state as { idx: number }).idx);
  await sidebar.getByRole('treeitem', { name: /広い画面のひとつめ/ }).click();
  await selected('広い画面のひとつめ');
  await sidebar.getByRole('treeitem', { name: /広い画面のふたつめ/ }).click();
  await selected('広い画面のふたつめ');
  const at = await length();
  await sidebar.getByRole('treeitem', { name: /広い画面のふたつめ/ }).click();
  await expect.poll(length).toBe(at);

  await back(page);
  await selected('広い画面のひとつめ');
  await forward(page);
  await selected('広い画面のふたつめ');

  await sidebar.getByRole('link', { name: 'プロジェクト' }).or(sidebar.getByRole('button', { name: 'プロジェクト', exact: true })).first().click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect.poll(length).toBe(at + 1);
  await back(page);
  await expect(page).not.toHaveURL(/\/projects$/);
  await selected('広い画面のふたつめ');
});

/** A thread with one conversation that has answered, opened from the list on a phone. */
async function threadWithReply(browser: Browser, title: string) {
  await trust();
  const { id } = await thread(title);
  const opened = await phone(browser);
  await opened.page.goto(hub.harness.baseUrl);
  await row(opened.page, title).tap();
  await opened.page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill('こんにちは');
  await opened.page.getByRole('button', { name: '開始' }).tap();
  await expect(done(opened.page)).toHaveCount(1);
  return { ...opened, id };
}

test('goes back to the list and forward to the end through the tabs added from "+" and chosen in the list of tabs', async ({ browser }) => {
  const { context, page } = await threadWithReply(browser, '行き来の仕事');
  await addTab(page, 'Git');
  await expect(page.locator('.git-body').filter({ visible: true })).toBeVisible();
  await addTab(page, '差分');
  await expect(page.locator('.git-diff').filter({ visible: true })).toBeVisible();

  const steps = [await seen(page)];
  while (steps.at(-1) !== 'list') {
    await back(page);
    await expect.poll(() => seen(page)).not.toBe(steps.at(-1));
    steps.push(await seen(page));
  }
  expect(steps).toHaveLength(4);
  for (const expected of steps.slice(0, -1).reverse()) {
    await forward(page);
    await expect.poll(() => seen(page)).toBe(expected);
  }

  // Chosen in the list of tabs inside: one "back" is the tab before, with no list left over it.
  const before = await seen(page);
  await page.locator('.thread-view .next-tabbar-actions').filter({ visible: true }).getByRole('button', { name: 'タブの一覧' }).tap();
  const sheet = page.getByRole('dialog', { name: '開いているタブ' });
  await sheet.getByRole('button', { name: 'チャット', exact: true }).tap();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => seen(page)).toBe('チャット');
  await back(page);
  await expect.poll(() => seen(page)).toBe(before);
  await expect(sheet).toHaveCount(0);

  // A tab moved in the list: the keyboard stays on it, and its place is told.
  await page.locator('.thread-view .next-tabbar-actions').filter({ visible: true }).getByRole('button', { name: 'タブの一覧' }).tap();
  await sheet.getByRole('button', { name: 'チャット の並べ替え' }).tap();
  await page.getByRole('menuitem', { name: '後ろへ動かす' }).tap();
  await expect(sheet.getByRole('button', { name: 'チャット の並べ替え' })).toBeFocused();
  await expect(sheet.getByRole('status')).toContainText('3 件中 2 番目');
  await shot(page, 'tab-list-moved');
  await context.close();
});

test('keeps the header and the input on the screen when the keyboard comes at once, and at twice the size', async ({ browser }) => {
  const { context, page } = await threadWithReply(browser, 'キーボードの仕事');
  for (const [width, full, above, lines] of [[390, 780, 460, 1], [320, 640, 340, 5]]) {
    await page.setViewportSize({ width, height: full });
    await composer(page).tap();
    await composer(page).fill(Array.from({ length: lines }, (_, i) => `行 ${i}`).join('\n'));
    await page.setViewportSize({ width, height: above });
    await expect.poll(async () => (await header(page).boundingBox())!.y).toBeGreaterThanOrEqual(0);
    await expect(composer(page)).toBeInViewport({ ratio: 1 });
    await expect(send(page)).toBeInViewport({ ratio: 1 });
    await shot(page, `keyboard-at-once-${width}`);
  }
  await page.setViewportSize({ width: 195, height: 390 });
  await expect.poll(async () => (await composer(page).boundingBox())!.width).toBeGreaterThan(100);
  await expect(send(page)).toBeInViewport({ ratio: 1 });
  expect((await header(page).locator('.thread-name').boundingBox())!.width).toBeGreaterThan(50);
  expect(await overflows(page)).toBe(false);
  await shot(page, 'twice-the-size');

  await page.setViewportSize(PHONE);
  await header(page).getByRole('button', { name: 'スレッドのメニュー' }).tap();
  await expect(menuItem(page, /^この会話: W-\d+/)).toBeVisible();
  // The last of the menu is reached too.
  await menuItem(page, 'この会話をアーカイブ').scrollIntoViewIfNeeded();
  await expect(menuItem(page, 'この会話をアーカイブ')).toBeInViewport({ ratio: 1 });
  await shot(page, 'conversation-number');
  await page.keyboard.press('Escape');

  await addTab(page, 'ブラウザ');
  const bar = page.locator('.browser-url-bar').filter({ visible: true });
  for (const name of ['移動', 'そのほかの操作']) await expect(bar.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
  await shot(page, 'browser-390');
  await context.close();
});

test('goes back from a thread of a project, and from one started at an issue', async ({ browser }) => {
  const issue = {
    number: 7, title: '見本のイシュー', body: '本文', state: 'open', labels: [], user: { login: 'someone', avatarUrl: '' },
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl: 'https://github.com/example/demo/issues/7',
  };
  await post(`/projects/${hub.projectId}/repositories`, { url: 'https://github.com/example/demo', provider: 'github', owner: 'example', repo_name: 'demo' });
  await thread('前からある仕事');
  const { context, page } = await phone(browser);
  await page.route('**/api/projects/*/remote-issues?*', (route) => route.fulfill({ json: { issues: [issue], hasMore: false } }));
  await page.route('**/api/projects/*/remote-issues/7?*', (route) => route.fulfill({ json: issue }));
  await page.goto(hub.harness.baseUrl);
  await bottom(page).getByRole('button', { name: 'プロジェクト' }).tap();
  await page.getByRole('button').filter({ has: page.getByText('chat', { exact: true }) }).tap();
  const section = (name: string) => page.getByRole('tab', { name, exact: true });
  const threadsSection = page.locator('.project-tab').filter({ visible: true });

  await section('スレッド').tap();
  await threadsSection.getByRole('treeitem', { name: /前からある仕事/ }).tap();
  const heading = header(page).getByRole('heading', { name: /前からある仕事/ });
  await expect(heading).toBeVisible();
  await back(page);
  await expect(heading).toHaveCount(0);
  await expect(section('スレッド')).toHaveAttribute('aria-selected', 'true');
  await forward(page);
  await expect(heading).toBeVisible();
  await back(page);

  await section('リポジトリ').tap();
  await page.locator('[data-project-issue="7"]').filter({ visible: true }).tap();
  await page.getByRole('button', { name: 'このイシューでスレッドを始める' }).tap();
  const first = page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true });
  await expect(first).toBeVisible();
  await back(page);
  await expect(first).toHaveCount(0);
  await expect(section('リポジトリ')).toHaveAttribute('aria-selected', 'true');
  await forward(page);
  await expect(first).toBeVisible();
  await context.close();
});

test('starts a workflow from the thread\'s menu, and its tab keeps the rows and goes back and forward', async ({ browser }) => {
  await post('/execution-profiles', { name: 'e2e', label: '確認用', harness: 'claude', permissionMode: 'default' });
  const { context, page } = await threadWithReply(browser, 'ワークフローの仕事');
  const dialog = page.getByRole('dialog', { name: 'ワークフローを始める' });
  const request = dialog.getByRole('textbox', { name: '依頼文' });
  await header(page).getByRole('button', { name: 'スレッドのメニュー' }).tap();
  await menuItem(page, 'ワークフローを始める').tap();
  await request.fill('一覧を日付で絞り込みたい');
  // "Back" closes the dialog, and what was written is there when it is opened again.
  await back(page);
  await expect(dialog).toHaveCount(0);
  await plus(page).first().tap();
  await page.getByRole('dialog', { name: 'タブを追加' }).getByRole('button', { name: 'ワークフローを始める' }).tap();
  await expect(request).toHaveValue('一覧を日付で絞り込みたい');
  await dialog.getByRole('combobox', { name: 'ワークフロー' }).selectOption({ label: '開発の標準' });
  await dialog.getByRole('combobox', { name: '既定の実行設定' }).selectOption({ label: '確認用' });
  const server = dialog.getByRole('combobox', { name: 'サーバー' });
  if (await server.inputValue() === '') await server.selectOption({ index: 1 });
  await shot(page, 'workflow-dialog');
  await dialog.getByRole('button', { name: '始める', exact: true }).tap();
  await expect(dialog).toHaveCount(0);

  await expect.poll(() => seen(page)).toBe('ワークフロー');
  // Two rows above it: the thread's heading and the tabs inside.
  await expect(page.locator('.chat-header').filter({ visible: true })).toHaveCount(0);
  await expect(page.locator('.thread-conversations').filter({ visible: true })).toHaveCount(0);
  await expect(page.locator('.next-tabbar').filter({ visible: true })).toHaveCount(1);
  expect(await overflows(page)).toBe(false);
  await shot(page, 'workflow-tab');
  await back(page);
  await expect.poll(() => seen(page)).not.toBe('ワークフロー');
  await expect(dialog).toHaveCount(0);
  await forward(page);
  await expect.poll(() => seen(page)).toBe('ワークフロー');
  await back(page);
  await back(page);
  await expect.poll(() => seen(page)).toBe('list');
  await context.close();
});

test('keeps the browser\'s address readable and its history on the screen, also at twice the size', async ({ browser }) => {
  const { context, page } = await threadWithReply(browser, '住所の仕事');
  await page.route('**/api/browser/status?*', (route) => route.fulfill({ json: { running: true, clientCount: 0, pages: [] } }));
  await page.routeWebSocket(/[?&]mode=browser/, (socket) => socket.send(JSON.stringify({ type: 'url', url: 'http://example.test/a/long/address/that/does/not/fit/the/screen' })));
  // A mocked socket is seen by the page only from its next load on.
  await page.reload();
  await expect(done(page)).toHaveCount(1);
  await addTab(page, 'ブラウザ');
  const bar = page.locator('.browser-url-bar').filter({ visible: true });
  await expect(bar).toBeVisible();
  for (const width of [390, 195]) {
    await page.setViewportSize({ width, height: 700 });
    expect((await bar.locator('.browser-url-input').boundingBox())!.width).toBeGreaterThanOrEqual(96);
    await bar.getByRole('button', { name: 'そのほかの操作' }).tap();
    await page.getByRole('menuitem', { name: '履歴' }).tap();
    const history = page.getByRole('menu', { name: '閲覧履歴' });
    await expect(history).toBeInViewport({ ratio: 1 });
    await shot(page, `browser-history-${width}`);
    await back(page);
    await expect(history).toHaveCount(0);
  }
  await context.close();
});

test('a press begun on a button of one conversation does not press the one of another that came into its place', async ({ browser }) => {
  test.setTimeout(150_000);
  await trust();
  const { id } = await thread('押し間違い');
  const { context, page } = await phone(browser);
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  const say = async (text: string) => {
    await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill(text);
    await page.getByRole('button', { name: '開始' }).click();
  };
  await say('ひとつめ');
  await expect(done(page)).toHaveCount(1);
  await plus(page).click();
  await page.getByRole('dialog', { name: 'タブを追加' }).getByRole('button', { name: 'サブチャット' }).click();
  await say('ふたつめ');
  await expect(done(page)).toHaveCount(1);
  await page.getByRole('tab', { name: 'チャット', exact: true }).tap();
  const cards = page.getByRole('tablist', { name: '会話' }).filter({ visible: true }).getByRole('tab');
  await expect(cards).toHaveCount(2);
  const conversations = await hub.harness.api<{ conversationList: { number: number }[] }>(`/threads/${id}`);
  for (const { number } of conversations.conversationList) await hub.enableMessaging(number);

  const messages = page.locator('.thread-row-buttons').getByRole('button', { name: /^連絡/ }).filter({ visible: true });
  // Both have their button read before the press: what comes into its place is there at once.
  for (const card of [0, 1]) {
    await cards.nth(card).tap();
    await expect(messages).toHaveCount(1);
  }
  const panel = page.getByRole('dialog', { name: '連絡' });
  const box = (await messages.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  // The other conversation comes to the front between the lift and the click of the tap: its button is under the finger.
  const chosen = await cards.evaluateAll((all) => all.findIndex((card) => card.getAttribute('aria-selected') === 'true'));
  await cards.nth(1 - chosen).evaluate((card: HTMLElement) => {
    window.addEventListener('pointerup', () => card.click(), { capture: true, once: true });
  });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(cards.nth(1 - chosen)).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(500);
  await expect(panel).toHaveCount(0);

  // A press on what is there now is taken.
  await messages.tap();
  await expect(panel).toBeVisible();
  await context.close();
});
