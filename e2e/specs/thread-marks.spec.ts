// The short rows in a conversation that say what it asked or made there, through a real hub: the scripted `claude` is given
// the hub's tools with its own key. `SHOTS_DIR` keeps pictures of each.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => {
  hub = await startChatHub();
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
});
test.afterAll(async () => { await hub.stop(); });

const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });

async function open(browser: Browser, viewport: { width: number; height: number }, touch: boolean) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await page.addInitScript((token) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, hub.harness.uiToken);
  await page.goto(hub.harness.baseUrl);
  return { context, page };
}

const threadRow = (page: Page, name: RegExp) => page.getByRole('treeitem', { name }).filter({ visible: true }).first();
const mark = (page: Page, name: string | RegExp) => page.locator('.conversation-mark').filter({ hasText: name, visible: true });
const marks = (page: Page) => page.locator('.conversation-mark').filter({ visible: true });
const replies = (page: Page) => page.getByText('done', { exact: true }).filter({ visible: true });
const composer = (page: Page) => page.locator('.thread-textarea').filter({ visible: true });
const panel = (page: Page, list: 'confirm' | 'todo') => page.locator(`[role="tabpanel"][id*="thread-actions"][id$="${list}"]`);
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const shot = async (page: Page, name: string) => {
  if (!process.env.SHOTS_DIR) return;
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

/** The ratio of a mark's words to what it is painted on. */
const contrast = (button: Locator) => button.evaluate((element) => {
  const pixel = (color: string) => {
    const context = document.createElement('canvas').getContext('2d')!;
    context.fillStyle = getComputedStyle(document.body).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const light = (rgb: number[]) => rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [a, b] = [light(pixel(getComputedStyle(element).color)), light(pixel(getComputedStyle(element).backgroundColor))];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
});

async function startThread(title: string, page: Page, words: string) {
  const { id } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
  await threadRow(page, new RegExp(title)).click();
  await page.getByRole('combobox', { name: '許可' }).selectOption({ label: '確認する' });
  await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill(words);
  await page.getByRole('button', { name: '開始' }).click();
  await expect(replies(page)).toHaveCount(1);
  const detail = await hub.harness.api<{ conversationList: { id: number }[] }>(`/threads/${id}`);
  const sessionId = detail.conversationList[0]!.id;
  const { session } = await hub.harness.api<{ session: { harnessSessionId: string } }>(`/sessions/${sessionId}`);
  const tool = async (name: string, args: Record<string, unknown>) => {
    const answered = await hub.mcpTool(session.harnessSessionId, name, args);
    expect(answered.isError).toBeFalsy();
    return JSON.parse(answered.text) as { id?: string; thread?: string };
  };
  const say = async (text: string) => {
    const before = await replies(page).count();
    // What the test made is placed by the second: the next words are of a later one, as a person's would be.
    await page.waitForTimeout(1_100);
    await composer(page).fill(text);
    await composer(page).press('Control+Enter');
    await expect.poll(() => replies(page).count()).toBeGreaterThan(before);
  };
  const reason = [{ type: 'reason', text: '利用は続いていて、作り直しには予算の相談が要るためです。' }];
  const confirm = (question: string) => tool('ask_confirm', {
    title: question, irreversible: false, evidence: reason, options: [{ id: 'a', label: '上げる' }, { id: 'b', label: '作り直す' }],
  });
  const todo = (what: string) => tool('add_todo', { title: what, irreversible: false, evidence: reason });
  const subthread = (name: string) => tool('create_subthread', { title: name });
  const actionOf = async (requestId: string) => (await hub.harness.api<{ id: number; requestId: string; rev: number }[]>(`/actions?state=open&threadId=${id}`))
    .find((action) => action.requestId === requestId)!;
  return { id, say, confirm, todo, subthread, actionOf };
}

test('marks what was asked and made, says what is over, and takes to each', async ({ browser }) => {
  test.setTimeout(240_000);
  const { context, page } = await open(browser, { width: 1440, height: 900 }, false);
  const work = await startThread('PHP の脆弱性の対応', page, 'PHP の脆弱性を、管理しているプロジェクト全体で進めたい。');

  for (const name of ['社内ポータル', '予約システム', '会員サイト', '採用サイト']) await work.subthread(name);
  const first = await work.confirm('採用サイトは、版を上げるか作り直すか');
  await expect(mark(page, 'サブスレッド 4 件')).toBeVisible();
  await expect(mark(page, '確認を出しました')).toBeVisible();
  await shot(page, '1440-waiting');

  await work.say('別件だけど、来月のサーバー更新の費用も出しておいて。');
  const second = await work.confirm('会員サイトの本番に当てる日');
  await work.confirm('使わない古い部品を消すか');
  const notice = await work.todo('お客様へのお知らせを確認して送る');
  await expect(mark(page, '確認を 2 件出しました')).toBeVisible();
  await expect(mark(page, 'ToDo を出しました')).toBeVisible();
  await work.say('お知らせの文面は後で見ます。');
  await work.subthread('費用の見積もり');
  await expect(mark(page, 'サブスレッド 1 件')).toBeVisible();

  // Each row stands after the reply in which it was made.
  const order = await page.locator('.thread-marks, .transcript-column').filter({ visible: true }).locator('.conversation-mark').allInnerTexts();
  expect(order.map((words) => words.trim())).toEqual(['サブスレッド 4 件', '確認を出しました', '確認を 2 件出しました', 'ToDo を出しました', 'サブスレッド 1 件']);

  // One answered of two, without the page read again.
  const answered = await work.actionOf(second.id!);
  await post('/held-answers', { id: randomUUID(), source: 'action', itemId: String(answered.id), rev: String(answered.rev), answer: { action: 'choose', optionId: 'a' } });
  await expect(mark(page, '確認を 2 件出しました・残り 1')).toBeVisible({ timeout: 30_000 });
  await shot(page, '1440-partly-over');

  for (const asked of [first, notice]) {
    const action = await work.actionOf(asked.id!);
    await post(`/actions/${action.id}/withdraw`, { reason: '方針が変わりました' });
  }
  await expect(mark(page, '確認は取り下げました')).toBeVisible();
  await expect(mark(page, 'ToDo は取り下げました')).toBeVisible();
  for (const button of await marks(page).all()) expect(await contrast(button)).toBeGreaterThanOrEqual(4.5);
  await mark(page, '確認は取り下げました').scrollIntoViewIfNeeded();
  await shot(page, '1440-over');

  // The one that waits is shown in the tab beside the conversation.
  await mark(page, '確認を 2 件出しました・残り 1').click();
  await expect(panel(page, 'confirm').getByRole('heading', { name: /使わない古い部品を消すか/ })).toBeVisible();
  // One that is over shows what became of it, and is not only said to be over.
  await mark(page, '確認は取り下げました').click();
  await expect(panel(page, 'confirm').getByRole('heading', { name: /採用サイトは/ })).toBeVisible();

  await mark(page, 'サブスレッド 4 件').click();
  await expect(page.getByRole('menuitem')).toHaveCount(4);
  await shot(page, '1440-choose-subthread');
  await page.keyboard.press('Escape');
  await expect(mark(page, 'サブスレッド 4 件')).toBeFocused();
  await mark(page, 'サブスレッド 1 件').click();
  await expect(page.getByRole('heading', { name: /費用の見積もり/ }).filter({ visible: true }).first()).toBeVisible();
  await context.close();
});

test('is pressed on a phone, and takes nothing that came under the finger', async ({ browser }) => {
  test.setTimeout(180_000);
  const { context, page } = await open(browser, { width: 390, height: 844 }, true);
  const work = await startThread('請求書 PDF が遅い原因', page, '請求書 PDF の出力が遅い。');
  await work.confirm('直し方はどれにするか');
  const pressed = mark(page, '確認を出しました');
  await expect(pressed).toBeVisible();

  // The finger is down while a sub-thread joins the row, and the click lands on that.
  await pressed.dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', isPrimary: true });
  await work.subthread('予約システム');
  const joined = mark(page, 'サブスレッド 1 件');
  await expect(joined).toBeVisible();
  expect((await marks(page).allInnerTexts()).map((words) => words.trim())).toEqual(['確認を出しました', 'サブスレッド 1 件']);
  await joined.dispatchEvent('click');
  await expect(page.getByRole('heading', { name: /請求書 PDF が遅い原因/ }).filter({ visible: true }).first()).toBeVisible();

  for (const button of await marks(page).all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await overflows(page)).toBe(false);
  await shot(page, '390-waiting');
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflows(page)).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });

  await pressed.tap();
  await expect(panel(page, 'confirm').getByRole('heading', { name: /直し方はどれにするか/ })).toBeVisible();
  await context.close();
});

test('shows the states and the choice on a phone', async ({ browser }) => {
  test.skip(!process.env.SHOTS_DIR, 'pictures only');
  test.setTimeout(180_000);
  const { context, page } = await open(browser, { width: 390, height: 844 }, true);
  const work = await startThread('1 月のリリース準備', page, '1 月の分をまとめて、決めることを出して。');
  for (const name of ['社内ポータル', '会員サイト']) await work.subthread(name);
  const one = await work.confirm('お知らせ機能を次の版に回すか');
  await work.confirm('公開の日');
  const notice = await work.todo('お知らせの文面を確かめる');
  await work.say('ほかは任せます。');
  const action = await work.actionOf(one.id!);
  await post(`/actions/${action.id}/withdraw`, { reason: '方針が変わりました' });
  await expect(mark(page, '残り 1')).toBeVisible();
  // After the reply they were made in, above what was said next.
  const next = page.getByText('ほかは任せます。', { exact: true }).filter({ visible: true });
  expect((await marks(page).first().boundingBox())!.y).toBeGreaterThan((await replies(page).first().boundingBox())!.y);
  expect((await marks(page).last().boundingBox())!.y).toBeLessThan((await next.boundingBox())!.y);
  await shot(page, '390-partly-over');
  const last = await work.actionOf(notice.id!);
  await post(`/actions/${last.id}/withdraw`, { reason: '不要になりました' });
  await expect(mark(page, 'ToDo は取り下げました')).toBeVisible();
  await shot(page, '390-over');
  await mark(page, 'サブスレッド 2 件').tap();
  await expect(page.getByRole('menuitem')).toHaveCount(2);
  await shot(page, '390-choose-subthread');
  await context.close();
});
