// A thread's confirmations and to-dos answered beside its conversation, through a real hub: on a wide screen in the right
// pane, on a phone in the tabs inside the thread. `SHOTS_DIR` keeps pictures of each.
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

async function confirmIn(threadId: number, title: string, choices: string[]): Promise<number> {
  const { id } = await post<{ id: number }>(`/threads/${threadId}/actions`, {
    requestId: randomUUID(), kind: 'confirm', title, irreversible: false, evidence: [{ type: 'reason', text: '利用は続いていて、作り直しには予算の相談が要るためです。' }],
    options: choices.map((label, index) => ({ id: `o${index}`, label })), recommended: 'o0', detail: '答えるまで、この作業だけが止まります。',
  });
  return id;
}

/** A thread with sub-threads, three things to decide (two of them a sub-thread's) and one to do. */
async function work(title: string) {
  const { id } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
  const subthread = async (name: string) => (await post<{ id: number }>(`/threads/${id}/subthreads`, { title: name })).id;
  const site = await subthread('会員サイト');
  const careers = await subthread('採用サイト');
  const actions = [
    await confirmIn(careers, '採用サイトは、版を上げるか作り直すか', ['上げる', '作り直す', 'もっと調べる']),
    await confirmIn(site, '会員サイトの本番に当てる日', ['1/8（金）22:00', '1/12（火）22:00']),
    await confirmIn(id, '使わない古い部品を消すか', ['消す', '残す']),
  ];
  await post(`/threads/${id}/actions`, {
    requestId: randomUUID(), kind: 'todo', title: 'お客様へのお知らせを確認して送る', irreversible: false, evidence: [{ type: 'reason', text: 'azito からは送れないためです。' }],
    detail: '会員サイトを夜に止めるため、前もって知らせます。\n\n- [ ] 文面を確かめる\n- [ ] 担当の方へ送る',
  });
  return { id, actions };
}

const stateOf = async (id: number) => (await hub.harness.api<{ state: string }>(`/actions/${id}`)).state;

async function open(browser: Browser, viewport: { width: number; height: number }, touch: boolean, theme?: object) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await page.addInitScript((token) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, hub.harness.uiToken);
  if (theme) await page.addInitScript((saved) => { localStorage.setItem('azito-terminal-theme', saved); }, JSON.stringify(theme));
  await page.goto(hub.harness.baseUrl);
  return { context, page };
}

const threadRow = (page: Page, name: string | RegExp) => page.getByRole('treeitem', { name }).filter({ visible: true }).first();
const innerTab = (page: Page, name: RegExp) => page.locator('.thread-view .next-tab-select').filter({ hasText: name, visible: true });
const panel = (page: Page, list: 'confirm' | 'todo') => page.locator(`[role="tabpanel"][id*="thread-actions"][id$="${list}"]`);
const composer = (page: Page) => page.locator('.thread-textarea').filter({ visible: true });
const done = (page: Page) => page.getByText('done', { exact: true }).filter({ visible: true });
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const shot = async (page: Page, name: string) => {
  if (!process.env.SHOTS_DIR) return;
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

const LIGHT = { version: 1, global: { palette: { background: '#ffffff', foreground: '#111111' }, background: { scope: 'app' } }, customThemes: {}, projectOverrides: {} };

/** The ratio of the words of an element to what is painted under them, every surface above the page counted. */
const contrast = (target: Locator) => target.evaluate((element) => {
  const chain: Element[] = [];
  for (let each: Element | null = element; each; each = each.parentElement) chain.unshift(each);
  const context = document.createElement('canvas').getContext('2d')!;
  const paint = (color: string) => {
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const under = chain.map((each) => paint(getComputedStyle(each).backgroundColor)).at(-1)!;
  const words = paint(getComputedStyle(element).color);
  const light = (rgb: number[]) => rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [a, b] = [light(words), light(under)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
});

async function talk(page: Page, words: string) {
  await page.getByRole('combobox', { name: '許可' }).selectOption({ label: '確認する' });
  await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill(words);
  await page.getByRole('button', { name: '開始' }).click();
  await expect(done(page)).toHaveCount(1);
}

test('three confirmations are answered beside the conversation on a wide screen', async ({ browser }) => {
  test.setTimeout(150_000);
  const title = 'PHP の脆弱性の対応';
  const { id: threadId } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
  const { context, page } = await open(browser, { width: 1440, height: 900 }, false);
  await threadRow(page, new RegExp(title)).click();
  await talk(page, 'PHP の脆弱性を、管理しているプロジェクト全体で進めたい。');
  await expect(innerTab(page, /^確認/)).toHaveCount(0);

  // Asked while a reply is being typed: the input does not move until the person leaves it.
  await composer(page).click();
  await composer(page).pressSequentially('別件だけど、');
  const before = (await composer(page).boundingBox())!;
  const ids = [
    await confirmIn(threadId, '採用サイトは、版を上げるか作り直すか', ['上げる', '作り直す', 'もっと調べる']),
    await confirmIn(threadId, '会員サイトの本番に当てる日', ['1/8（金）22:00', '1/12（火）22:00']),
    await confirmIn(threadId, '使わない古い部品を消すか', ['消す', '残す']),
  ];
  await post(`/threads/${threadId}/actions`, { requestId: randomUUID(), kind: 'todo', title: 'お知らせを送る', irreversible: false, evidence: [{ type: 'reason', text: 'azito からは送れないためです。' }], detail: '前もって知らせます。' });
  await expect(threadRow(page, /確認\s*3/)).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(innerTab(page, /^確認/)).toHaveCount(0);
  expect(await composer(page).boundingBox()).toEqual(before);

  await composer(page).blur();
  await expect(innerTab(page, /^確認 3/)).toBeVisible();
  await expect(innerTab(page, /^ToDo 1/)).toBeVisible();
  await expect(done(page)).toHaveCount(1);
  await expect(composer(page)).toHaveValue('別件だけど、');

  const list = panel(page, 'confirm');
  for (const choice of [/上げる$/, /22:00$/, /消す$/]) await list.getByRole('button', { name: choice }).first().click();
  await list.getByRole('button', { name: '3 件を送信' }).click();
  await expect.poll(async () => Promise.all(ids.map(stateOf)), { timeout: 30_000 }).toEqual(['done', 'done', 'done']);
  await expect(innerTab(page, /^確認 0/)).toBeVisible();
  await expect(list).toContainText('対応が必要な項目はありません');
  await shot(page, '1440-empty');
  await context.close();
});

test('the tabs inside a thread answer the same on a phone, and the list has a row for each', async ({ browser }) => {
  test.setTimeout(150_000);
  const title = '会員まわりの対応';
  const { actions } = await work(title);
  const { context, page } = await open(browser, { width: 390, height: 844 }, true);
  await threadRow(page, new RegExp(title)).tap();
  // The conversation stays in front.
  await expect(innerTab(page, /^チャット/)).toHaveAttribute('aria-selected', 'true');
  await expect(innerTab(page, /^確認 3/)).toBeVisible();
  await expect(innerTab(page, /^ToDo 1/)).toBeVisible();

  await innerTab(page, /^確認 3/).tap();
  const list = panel(page, 'confirm');
  await expect(list).toContainText('会員サイト');
  await shot(page, '390-confirm');
  for (const choice of [/上げる$/, /22:00$/, /消す$/]) await list.getByRole('button', { name: choice }).first().tap();
  await list.getByRole('button', { name: '3 件を送信' }).tap();
  await expect.poll(async () => Promise.all(actions.map(stateOf)), { timeout: 30_000 }).toEqual(['done', 'done', 'done']);
  await expect(list).toContainText('対応が必要な項目はありません');
  await shot(page, '390-empty');
  await innerTab(page, /^ToDo 1/).tap();
  await expect(panel(page, 'todo')).toContainText('お客様へのお知らせ');
  await shot(page, '390-todo');
  expect(await overflows(page)).toBe(false);
  await context.close();
});

test('a row that comes under the finger does not take the press of the one pressed', async ({ browser }) => {
  test.setTimeout(90_000);
  const title = '指で開く対応';
  const { id } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
  await post(`/threads/${id}/actions`, { requestId: randomUUID(), kind: 'todo', title: '用意する', irreversible: false, evidence: [{ type: 'reason', text: 'azito からは送れないためです。' }], detail: '用意します。' });
  const { context, page } = await open(browser, { width: 390, height: 844 }, true);
  await threadRow(page, new RegExp(title)).locator('.thread-row-toggle').tap();
  const row = threadRow(page, /^ToDo\s*1/);
  const box = (await row.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  // How many wait in all, as the bottom menu says: it tells when the screen has read the new one.
  const waiting = page.getByRole('navigation', { name: '下のメニュー' }).getByRole('button', { name: /^アクション/ });
  await expect(waiting).toContainText(/\d/);
  const before = Number((await waiting.innerText()).match(/\d+/)![0]);
  const finger = await context.newCDPSession(page);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await confirmIn(id, '先に並ぶ確認', ['はい', 'いいえ']);
  await expect(waiting).toContainText(String(before + 1));
  await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(innerTab(page, /^ToDo 1/)).toHaveAttribute('aria-selected', 'true');
  await context.close();
});

for (const [name, viewport, touch] of [['1440', { width: 1440, height: 900 }, false], ['390', { width: 390, height: 844 }, true]] as const) {
  test(`pictures of a thread with sub-threads (${name})`, async ({ browser }) => {
    test.skip(!process.env.SHOTS_DIR, 'pictures are taken only when asked for');
    test.setTimeout(150_000);
    const title = `PHP の脆弱性の対応（${name}）`;
    const { id } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
    const { context, page } = await open(browser, viewport, touch);
    await threadRow(page, new RegExp(title.slice(0, 10))).click();
    await talk(page, 'PHP の脆弱性を、管理しているプロジェクト全体で進めたい。6 プロジェクトを調べて、対応が必要なものを教えて。');
    for (const [sub, question, choices] of [
      ['採用サイト', '採用サイトは、版を上げるか作り直すか', ['上げる', '作り直す', 'もっと調べる']],
      ['会員サイト', '会員サイトの本番に当てる日', ['1/8（金）22:00', '1/12（火）22:00']],
      ['予約システム', '帳票の確認を誰がするか', ['担当者に頼む', '自分']],
      ['社内ポータル', '社内ポータルの停止時間', ['夜', '昼休み', '休日']],
    ] as const) {
      const child = (await post<{ id: number }>(`/threads/${id}/subthreads`, { title: sub })).id;
      await confirmIn(child, question, [...choices]);
    }
    await confirmIn(id, '使わない古い部品を消すか', ['消す', '残す']);
    await confirmIn(id, 'テストの無い画面に、先にテストを足すか', ['足す', '後で', '不要']);
    await post(`/threads/${id}/actions`, {
      requestId: randomUUID(), kind: 'todo', title: 'お客様へのお知らせを確認して送る', irreversible: false, evidence: [{ type: 'reason', text: 'azito からは送れないためです。' }],
      detail: '会員サイトを夜に止めるため、前もって知らせます。\n\n- [ ] 文面を確かめる\n- [ ] 担当の方へ送る',
    });
    if (touch) {
      await expect(innerTab(page, /^確認 6/)).toBeVisible();
      await shot(page, `${name}-thread`);
      await page.getByRole('button', { name: '戻る', exact: true }).filter({ visible: true }).tap();
      await expect(threadRow(page, /確認\s*6/)).toBeVisible();
      await shot(page, `${name}-list`);
      await threadRow(page, new RegExp(title.slice(0, 10))).tap();
      await innerTab(page, /^確認 6/).tap();
      await shot(page, `${name}-confirm`);
      await innerTab(page, /^ToDo 1/).tap();
      await shot(page, `${name}-todo`);
      await panel(page, 'todo').locator('.action-row-read').first().tap();
      await shot(page, `${name}-todo-detail`);
    } else {
      await composer(page).blur();
      await expect(innerTab(page, /^確認 6/)).toBeVisible();
      await expect(threadRow(page, /確認\s*6/)).toBeVisible();
      await shot(page, `${name}-thread`);
      await panel(page, 'confirm').locator('.action-row-read').first().click();
      await shot(page, `${name}-confirm-detail`);
      await innerTab(page, /^ToDo 1/).click();
      await shot(page, `${name}-todo`);
      await panel(page, 'todo').locator('.action-row-read').first().click();
      await shot(page, `${name}-todo-detail`);
    }
    await context.close();
  });
}

for (const [width, height] of [[1440, 900], [1280, 800]] as const) {
  test(`permissions asked in the conversation are answered there, and nothing moves (${width})`, async ({ browser }) => {
    test.setTimeout(120_000);
    const title = `許可を求める作業（${width}）`;
    await post('/threads', { title, projectId: hub.projectId });
    const { context, page } = await open(browser, { width, height }, false);
    await threadRow(page, new RegExp(title.slice(0, 6) + '.*' + width)).click();
    await talk(page, '中を見てください。');
    const allow = page.getByRole('button', { name: '1 回だけ' });
    const places: number[] = [];
    for (let asked = 1; asked <= 3; asked += 1) {
      await composer(page).fill('permit:ls');
      // The focus stays in the input, as after writing a reply.
      await composer(page).press('Control+Enter');
      await expect(allow).toBeVisible();
      await expect(threadRow(page, /確認\s*1/)).toBeVisible();
      // Long after the card is there: what it asks brings nothing up at any time.
      await page.waitForTimeout(3_000);
      await expect(innerTab(page, /^確認/)).toHaveCount(0);
      if (asked === 1) await shot(page, `${width}-permission`);
      const box = (await allow.boundingBox())!;
      places.push(box.x);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.getByText('answered: allow').filter({ visible: true })).toHaveCount(asked);
    }
    expect(places).toEqual([places[0], places[0], places[0]]);
    await page.waitForTimeout(1_500);
    await expect(innerTab(page, /^確認/)).toHaveCount(0);
    await context.close();
  });
}

for (const [scheme, theme] of [['dark', undefined], ['light', LIGHT]] as const) {
  test(`a permission asked while an earlier record is read is told of there, and answered in the current conversation (${scheme})`, async ({ browser }) => {
    test.setTimeout(120_000);
    const title = `前の会話を読む作業（${scheme}）`;
    const { id } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
    const { context, page } = await open(browser, { width: 1440, height: 900 }, false, theme);
    await threadRow(page, new RegExp(title)).click();
    await talk(page, 'はじめの話です。');
    await composer(page).fill('/clear');
    await composer(page).press('Control+Enter');
    const records = page.getByRole('combobox', { name: '表示する会話' }).filter({ visible: true });
    await records.selectOption({ label: '前の会話 1' });
    const [conversation] = (await hub.harness.api<{ conversationList: { id: number }[] }>(`/threads/${id}`)).conversationList;
    await post(`/sessions/${conversation.id}/turns`, { id: randomUUID(), text: 'permit:ls' });
    const band = page.getByText('いまの会話が返事を待っています').filter({ visible: true });
    await expect(band).toBeVisible();
    await expect(innerTab(page, /^確認/)).toHaveCount(0);
    for (const words of [band, page.getByRole('button', { name: 'いまの会話へ' })]) expect(await contrast(words)).toBeGreaterThanOrEqual(4.5);
    await shot(page, `1440-earlier-record-${scheme}`);
    await page.getByRole('button', { name: 'いまの会話へ' }).click();
    await expect(band).toHaveCount(0);
    await page.getByRole('button', { name: '1 回だけ' }).click();
    await expect(page.getByText('answered: allow').filter({ visible: true })).toHaveCount(1);
    await context.close();
  });
}

test('no pane is made while a card that waits for an answer is on screen, whatever else comes to wait', async ({ browser }) => {
  test.setTimeout(120_000);
  const title = 'カードの出ている作業';
  const { id } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
  const { context, page } = await open(browser, { width: 1440, height: 900 }, false);
  await threadRow(page, new RegExp(title)).click();
  await talk(page, '中を見てください。');
  await composer(page).fill('permit:ls');
  await composer(page).press('Control+Enter');
  const allow = page.getByRole('button', { name: '1 回だけ' });
  await expect(allow).toBeVisible();
  const before = (await allow.boundingBox())!;
  await confirmIn(id, '別に決めること', ['はい', 'いいえ']);
  await expect(threadRow(page, /確認\s*2/)).toBeVisible();
  await page.waitForTimeout(2_000);
  await expect(innerTab(page, /^確認/)).toHaveCount(0);
  expect(await allow.boundingBox()).toEqual(before);
  await allow.click();
  await expect(innerTab(page, /^確認 1/)).toBeVisible();
  await context.close();
});

test('a thread with no conversation gets what is asked later beside it, although its empty field has the focus', async ({ browser }) => {
  test.setTimeout(90_000);
  const title = '会話の無い作業';
  const { id } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
  const { context, page } = await open(browser, { width: 1440, height: 900 }, false);
  await threadRow(page, new RegExp(title)).click();
  const first = page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true });
  await expect(first).toBeFocused();
  await confirmIn(id, '先に決めること', ['はい', 'いいえ']);
  await expect(innerTab(page, /^確認 1/)).toBeVisible();
  await expect(first).toBeFocused();
  await context.close();
});
