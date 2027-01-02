// The actions on a phone: a list and one item at a time, what "back" does at each step, and controls a finger can press.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

const PHONE = { width: 390, height: 780 };

let hub: ChatHub;
test.beforeAll(async () => {
  hub = await startChatHub();
  fs.mkdirSync(path.join(hub.projectDir, 'src'));
  fs.writeFileSync(path.join(hub.projectDir, 'README.md'), 'sample\n');
});
test.afterAll(async () => { await hub.stop(); });

const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });

/** A thread with confirmations of its own, and nothing else waiting from an earlier test. */
async function threadWithActions(title: string, names: string[], detail = '## 計画\n\n```ts\nconst sorted = items.toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));\n```'): Promise<number> {
  const { id } = await post<{ id: number }>('/threads', { title, projectId: hub.projectId });
  for (const name of names) {
    await post(`/threads/${id}/actions`, {
      requestId: randomUUID(), kind: 'confirm', title: name, irreversible: false,
      options: [{ id: 'a', label: '進める' }, { id: 'b', label: 'やめる' }], recommended: 'a',
      detail,
      evidence: [{ type: 'quote', source: '見本の本文', text: Array.from({ length: 12 }, (_, n) => `見本の根拠の ${n + 1} 行目`).join('\n\n') }],
    });
  }
  return id;
}

/**
 * Where the detail is scrolled to, once it has stopped: what follows a press or the keyboard scrolls after it, and what is
 * shown by then says nothing of whether it has.
 */
const settledPlace = (page: Page): Promise<number> => page.locator('.action-detail').evaluate((element) => new Promise<number>((resolve) => {
  let place = element.scrollTop;
  let still = 0;
  const look = () => {
    still = element.scrollTop === place ? still + 1 : 0;
    place = element.scrollTop;
    if (still < 10) requestAnimationFrame(look);
    else resolve(place);
  };
  requestAnimationFrame(look);
}));

async function phone(browser: Browser, threadId: number): Promise<Page> {
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await page.addInitScript(([token, id]) => {
    sessionStorage.setItem('azito_ui_token', token!);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    if (localStorage.getItem('azito.frame.next.tabs')) return;
    const tab = { id: `thread:${id}`, kind: 'thread', title: null, openerId: null, data: { threadId: Number(id) } };
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
  }, [hub.harness.uiToken, String(threadId)]);
  await page.goto(hub.harness.baseUrl);
  return page;
}

const bottom = (page: Page, name: string) => page.getByRole('navigation', { name: '下のメニュー' }).getByRole('button', { name: new RegExp(`^${name}`) });
const listRow = (page: Page, name: string) => page.locator('.action-row-title', { hasText: name }).filter({ visible: true });
const detail = (page: Page) => page.getByRole('region', { name: '詳細' });
const list = (page: Page) => page.getByRole('heading', { level: 2, name: /^アクション/ });
const threadShown = (page: Page) => page.locator('.thread-header').filter({ visible: true });
const threadList = (page: Page) => page.getByRole('region', { name: 'スレッドの一覧' });
/** A thread has no bottom menu: "‹" leads to the list, which has it. */
async function toActions(page: Page): Promise<void> {
  await threadShown(page).getByRole('button', { name: '戻る', exact: true }).tap();
  await expect(threadList(page)).toBeVisible();
  await bottom(page, 'アクション').tap();
}
const back = (page: Page) => page.evaluate(() => history.back());

/**
 * Turns the window, and waits until the screen has followed: the list and the item can be seen at both widths, so what is
 * seen of them says nothing of it. The bottom menu is there on a narrow screen alone.
 */
async function turn(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  // There on a narrow screen alone, though hidden over an item.
  await expect(page.locator('.next-mobile-nav')).toHaveCount(size.width <= 768 ? 1 : 0);
}

async function expectList(page: Page): Promise<void> {
  await expect(list(page)).toBeVisible();
  await expect(detail(page)).toHaveCount(0);
}
async function expectDetail(page: Page, name: string): Promise<void> {
  await expect(detail(page).getByRole('heading', { level: 3, name })).toBeVisible();
  await expect(list(page)).toBeHidden();
}

test('goes from the list to an item, answers, takes it back, answers, goes on, and back one screen at a time', async ({ browser }) => {
  test.setTimeout(120_000);
  const thread = await threadWithActions('通しの仕事', ['通し 1', '通し 2']);
  const page = await phone(browser, thread);
  await expect(threadShown(page)).toBeVisible();
  await toActions(page);
  await expectList(page);

  await listRow(page, '通し 1').tap();
  await expectDetail(page, '通し 1');
  await back(page);
  await expectList(page);
  await back(page);
  await expect(threadList(page)).toBeVisible();
  await page.evaluate(() => history.forward());
  await expectList(page);
  await page.evaluate(() => history.forward());
  await expectDetail(page, '通し 1');
  await detail(page).getByRole('button', { name: '戻る', exact: true }).tap();
  await expectList(page);

  await listRow(page, '通し 1').tap();
  await detail(page).getByRole('radio', { name: /進める/ }).tap();
  await detail(page).getByRole('button', { name: '送る' }).tap();
  await expect(detail(page).getByText(/送信します（あと \d+ 秒）/)).toBeVisible();
  // A button that took another's place takes no press right away: that would be the second of a double one.
  await page.waitForTimeout(600);
  await detail(page).getByRole('button', { name: '取り消す' }).tap();
  await expect(detail(page).getByRole('radio', { name: /進める/ })).toBeChecked();
  await page.waitForTimeout(600);
  await detail(page).getByRole('button', { name: '送る' }).tap();

  await expect(detail(page).getByText('済みました')).toBeVisible({ timeout: 20_000 });
  await expect(detail(page).getByText('済みました')).toBeInViewport();
  await detail(page).getByRole('button', { name: '次の項目へ' }).tap();
  await expectDetail(page, '通し 2');
  await back(page);
  await expectList(page);
  await back(page);
  await expect(threadList(page)).toBeVisible();
  await page.context().close();
});

test('keeps the completion notice beside the next action in portrait, landscape and wide layouts', async ({ browser }) => {
  test.setTimeout(120_000);
  const names = ['横向き完了', '中幅完了', '広幅完了', '次も待つ'];
  const thread = await threadWithActions('完了表示の仕事', names);
  const page = await phone(browser, thread);
  await toActions(page);

  await page.setViewportSize({ width: 844, height: 390 });
  await listRow(page, names[0]).tap();
  await expectDetail(page, names[0]);
  await detail(page).getByRole('radio', { name: /進める/ }).tap();
  await detail(page).getByRole('button', { name: '送る' }).tap();
  const notice = () => detail(page).getByText(/済みました|送信しました|ほかで答え/).first();
  await expect(notice()).toBeVisible({ timeout: 20_000 });
  await expect(notice()).toBeInViewport();
  await expect(detail(page).getByRole('button', { name: '次の項目へ' })).toBeInViewport();
  await detail(page).getByRole('button', { name: '次の項目へ' }).tap();
  await expectDetail(page, names[1]);

  for (const [name, viewport] of [
    [names[1], { width: 1000, height: 700 }],
    [names[2], { width: 1440, height: 600 }],
  ] as const) {
    await page.setViewportSize(viewport);
    await expect(detail(page).getByRole('heading', { level: 3, name })).toBeVisible();
    const items = await hub.harness.api<{ items: { source: string; itemId: string; rev: string; title: string }[] }>('/waiting-items');
    const item = items.items.find((candidate) => candidate.title === name)!;
    await post('/held-answers', { id: randomUUID(), source: item.source, itemId: item.itemId, rev: item.rev, answer: { action: 'choose', optionId: 'a' }, openedDetail: true });
    await expect(notice()).toBeVisible({ timeout: 20_000 });
    await expect(notice()).toBeInViewport();
    await expect(detail(page).getByRole('button', { name: '次の項目へ' })).toBeInViewport();
    if (name !== names[2]) {
      await detail(page).getByRole('button', { name: '次の項目へ' }).tap();
      await expectDetail(page, names[2]);
    }
  }
  await page.context().close();
});

test('finds the answer below a long plan and keeps the place after sending then cancelling', async ({ browser }) => {
  const longPlan = `## 長い計画\n\n${Array.from({ length: 45 }, (_, index) => `### 手順 ${index + 1}\n\n${'この段落は選択肢が最初の画面に出ない長さを作ります。'.repeat(4)}`).join('\n\n')}`;
  const thread = await threadWithActions('長い計画', ['長い確認'], longPlan);
  const page = await phone(browser, thread);
  await page.setViewportSize({ width: 390, height: 844 });
  await toActions(page);
  await listRow(page, '長い確認').tap();
  await expectDetail(page, '長い確認');

  const answer = detail(page).getByRole('radio', { name: /進める/ });
  const jump = detail(page).getByRole('button', { name: /答える場所へ移動/ });
  await expect(jump).toBeVisible();
  await jump.tap();
  await expect(answer).toBeInViewport();
  await expect(answer).toBeFocused();
  await answer.tap();
  await page.waitForTimeout(600);
  await detail(page).getByRole('button', { name: '送る' }).tap();
  await expect(detail(page).getByText(/送信します（あと \d+ 秒）/)).toBeVisible();
  const beforeCancel = await settledPlace(page);
  await page.waitForTimeout(600);
  await detail(page).getByRole('button', { name: '取り消す' }).tap();
  await expect(answer).toBeChecked();
  const afterCancel = await settledPlace(page);
  expect(Math.abs(afterCancel - beforeCancel)).toBeLessThan(40);
  await page.context().close();
});

test('keeps the item over a reload, a turn of the phone and the menu; says one was answered elsewhere', async ({ browser }) => {
  test.setTimeout(120_000);
  const thread = await threadWithActions('またぎの仕事', ['またぎ 1', 'またぎ 2']);
  const page = await phone(browser, thread);
  // Before it is drawn, the thread's entry of the history does not yet say what it shows, which a reload then loses.
  await expect(threadShown(page)).toBeVisible();
  await toActions(page);
  await listRow(page, 'またぎ 1').tap();
  await expectDetail(page, 'またぎ 1');
  await detail(page).getByRole('textbox').fill('書きかけ');

  await page.reload();
  await expectDetail(page, 'またぎ 1');
  await expect(detail(page).getByRole('textbox')).toHaveValue('書きかけ');
  await back(page);
  await expectList(page);

  // Wide, both stand side by side; narrow again, the item is still the one shown.
  await listRow(page, 'またぎ 1').tap();
  await turn(page, { width: 844, height: 390 });
  await expect(detail(page).getByRole('textbox')).toHaveValue('書きかけ');
  await turn(page, PHONE);
  await expectDetail(page, 'またぎ 1');
  await back(page);
  await expectList(page);

  // Closed while wide, by another view or by the detail's own "back": narrowing does not show it again.
  // Only where the list stands beside the detail can the view be changed with an item chosen.
  for (const [wide, close] of [
    [{ width: 1400, height: 800 }, async () => { await page.getByRole('tab', { name: /^ToDo/ }).tap(); await page.getByRole('tab', { name: /^確認/ }).tap(); }],
    [{ width: 844, height: 390 }, async () => { await detail(page).getByRole('button', { name: /一覧に戻る/ }).tap(); }],
  ] as const) {
    await listRow(page, 'またぎ 1').tap();
    await expectDetail(page, 'またぎ 1');
    await turn(page, wide);
    await close();
    // Narrowed only once it is closed here.
    await expect(list(page)).toBeVisible();
    await expect(detail(page).getByRole('heading', { level: 3 })).toHaveCount(0);
    await turn(page, PHONE);
    await expectList(page);
    await back(page);
    await expect(threadList(page)).toBeVisible();
    await bottom(page, 'アクション').tap();
    await expectList(page);
  }

  // An item has no bottom menu: its "‹" is the list, as "back" is, with nothing added to the history.
  await listRow(page, 'またぎ 1').tap();
  await expectDetail(page, 'またぎ 1');
  await expect(page.getByRole('navigation', { name: '下のメニュー' })).toBeHidden();
  await detail(page).getByRole('button', { name: '戻る', exact: true }).tap();
  await expectList(page);
  await back(page);
  await expect(threadList(page)).toBeVisible();
  await bottom(page, 'アクション').tap();
  await expectList(page);

  await listRow(page, 'またぎ 1').tap();
  await expectDetail(page, 'またぎ 1');
  await page.setViewportSize({ width: 390, height: 844 });
  const draft = detail(page).getByRole('textbox');
  await draft.fill('書きかけ');
  await keyboardUp(page, 420);
  const beforeExternal = await settledPlace(page);
  const waiting = await hub.harness.api<{ items: { source: string; itemId: string; rev: string; title: string }[] }>('/waiting-items');
  const item = waiting.items.find((candidate) => candidate.title === 'またぎ 1')!;
  await post('/held-answers', { id: randomUUID(), source: item.source, itemId: item.itemId, rev: item.rev, answer: { action: 'choose', optionId: 'a' }, openedDetail: true });
  await expect(detail(page).getByText(/ほかで答え|送信しました|済みました/).first()).toBeVisible({ timeout: 20_000 });
  await expect(detail(page).getByRole('button', { name: '次の項目へ' })).toBeVisible({ timeout: 20_000 });
  await expect(detail(page).getByText(/ほかで答え|送信しました|済みました/).first()).toBeInViewport();
  await expect(draft).toHaveValue('書きかけ');
  const afterExternal = await settledPlace(page);
  expect(Math.abs(afterExternal - beforeExternal)).toBeLessThan(40);
  await back(page);
  await expectList(page);

  // Left open, then gone: a reload shows the list, and no other item.
  await listRow(page, 'またぎ 2').tap();
  await expectDetail(page, 'またぎ 2');
  const other = (await hub.harness.api<typeof waiting>('/waiting-items')).items.find((candidate) => candidate.title === 'またぎ 2')!;
  await page.goto('about:blank');
  await post('/held-answers', { id: randomUUID(), source: other.source, itemId: other.itemId, rev: other.rev, answer: { action: 'choose', optionId: 'a' }, openedDetail: true });
  await expect.poll(async () => (await hub.harness.api<typeof waiting>('/waiting-items')).items.some((candidate) => candidate.title === 'またぎ 2'), { timeout: 20_000 }).toBe(false);
  await page.goBack();
  await expectList(page);
  await page.context().close();
});

test('opens the row that was pressed although one arrives above it before the finger is lifted', async ({ browser }) => {
  const thread = await threadWithActions('押す仕事', ['押す 1', '押す 2']);
  const page = await phone(browser, thread);
  await toActions(page);
  const target = listRow(page, '押す 2');
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 40, y: box.y + box.height / 2 }] });
  await threadWithActions('割り込む仕事', ['割り込み']);
  await page.waitForTimeout(2_500);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expectDetail(page, '押す 2');
  await page.context().close();
});

/** What can be pressed under `root` and is smaller than a finger needs, or lies over another. */
const tooSmall = (root: Locator) => root.evaluate((element) => {
  const pressable = 'button, input, select, textarea, a[href], [role="button"], [role="tab"], [role="radio"], [role="checkbox"]';
  const seen = [...element.querySelectorAll<HTMLElement>(pressable)].flatMap((node) => {
    // A link among words is not a target of its own, and a box is pressed by its label too.
    if (node.closest('[inert]') || node.matches('.md-content a')) return [];
    const box = (node.matches('input[type="checkbox"]') ? node.closest('label') ?? node : node).getBoundingClientRect();
    if (box.width === 0 || getComputedStyle(node).visibility === 'hidden') return [];
    return [{ node, box, name: `${node.tagName.toLowerCase()}.${node.className} "${(node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 30)}"` }];
  });
  // Only the part that is on screen can lie over something: what is scrolled out from under a bar is not pressed there.
  const shown = (node: HTMLElement, box: DOMRect) => {
    let { left, right, top, bottom } = box;
    // The band with the send button stays at the foot of what scrolls: what passes under it is not pressed there.
    const band = node.closest('.action-detail')?.querySelector('.action-detail-send');
    if (band && !band.contains(node)) bottom = Math.min(bottom, band.getBoundingClientRect().top);
    // So does the row of "‹" at its top.
    const up = node.closest('.action-detail')?.querySelector('.action-detail-up');
    if (up && !up.contains(node)) top = Math.max(top, up.getBoundingClientRect().bottom);
    for (let at = node.parentElement; at; at = at.parentElement) {
      if (getComputedStyle(at).overflowY === 'visible') continue;
      const clip = at.getBoundingClientRect();
      left = Math.max(left, clip.left); right = Math.min(right, clip.right); top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom);
    }
    return { left, right, top, bottom };
  };
  const small = seen.filter(({ box }) => box.width < 43.5 || box.height < 43.5).map(({ name, box }) => `small ${Math.round(box.width)}x${Math.round(box.height)} ${name}`);
  const onScreen = seen.map((one) => ({ ...one, box: shown(one.node, one.box) }));
  const over = onScreen.flatMap((one, at) => onScreen.slice(at + 1)
    .filter((two) => !one.node.contains(two.node) && !two.node.contains(one.node)
      && Math.min(one.box.right, two.box.right) - Math.max(one.box.left, two.box.left) > 1
      && Math.min(one.box.bottom, two.box.bottom) - Math.max(one.box.top, two.box.top) > 1)
    .map((two) => `overlap ${one.name} / ${two.name}`));
  return [...small, ...over];
});
const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test('has controls a finger can press in the actions, the files and the new terminal', async ({ browser }) => {
  test.setTimeout(120_000);
  const thread = await threadWithActions('大きさの仕事', ['大きさ 1']);
  await post(`/threads/${thread}/actions`, {
    requestId: randomUUID(), kind: 'todo', title: '大きさの ToDo', irreversible: false,
    detail: '1. 見本を開く\n\n- [ ] 見たことを確かめる\n- [ ] 次へ進む\n\n```sh\necho sample\n```', evidence: [{ type: 'reason', text: '見本の理由' }],
  });
  const page = await phone(browser, thread);
  await toActions(page);
  await expectList(page);
  const tab = page.locator('.actions-tab').filter({ visible: true });
  expect(await tooSmall(tab)).toEqual([]);
  await noSideways(page);
  await listRow(page, '大きさ 1').tap();
  await expectDetail(page, '大きさ 1');
  await expect(detail(page).getByRole('button', { name: '全文を表示' })).toBeVisible();
  expect(await tooSmall(detail(page))).toEqual([]);
  await noSideways(page);
  await back(page);
  await page.getByRole('tab', { name: /^ToDo/ }).tap();
  await listRow(page, '大きさの ToDo').tap();
  await expectDetail(page, '大きさの ToDo');
  expect(await tooSmall(detail(page))).toEqual([]);

  await detail(page).getByRole('button', { name: '戻る', exact: true }).tap();
  await expectList(page);
  await bottom(page, 'スレッド').tap();
  await page.getByRole('treeitem', { name: /大きさの仕事/ }).tap();
  const plus = page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).first();
  const sheet = page.getByRole('dialog', { name: 'タブを追加' });
  await plus.tap();
  await sheet.getByRole('button', { name: 'ファイル', exact: true }).tap();
  const files = page.locator('.files-tab').filter({ visible: true });
  await expect(files.getByRole('button', { name: /README\.md/ })).toBeVisible();
  expect(await tooSmall(files.locator('.files-head'))).toEqual([]);
  expect(await tooSmall(files.locator('.files-list'))).toEqual([]);
  await files.getByRole('button', { name: 'ファイルを検索' }).tap();
  await files.getByRole('textbox').first().fill('sample');
  await expect(files.getByRole('button', { name: /README\.md/ }).first()).toBeVisible();
  expect(await tooSmall(files.locator('.files-list'))).toEqual([]);
  await noSideways(page);

  await plus.tap();
  await sheet.getByRole('button', { name: 'ターミナル', exact: true }).tap();
  const dialog = page.getByRole('dialog', { name: /ターミナル/ });
  await expect(dialog.getByRole('button', { name: '作成して追加' })).toBeEnabled();
  expect(await tooSmall(dialog)).toEqual([]);
  await page.context().close();
});

test('opens the request a step waits with from the step, and goes back to the list and then to the workflow', async ({ browser }) => {
  test.setTimeout(180_000);
  const { execFileSync } = await import('node:child_process');
  const git = (...args: string[]) => execFileSync('git', ['-C', hub.projectDir, ...args]);
  git('init', '-b', 'main');
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '--allow-empty', '-m', 'first');
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await post('/execution-profiles', { name: 'asks', label: '確認する', harness: 'claude', model: null, effort: null, permissionMode: 'default', extraArgs: [] });
  const { id } = await post<{ id: number }>('/threads', { title: '許可を求める仕事', projectId: hub.projectId });
  const page = await phone(browser, id);
  await page.getByRole('button', { name: 'スレッドのメニュー' }).tap();
  await page.getByRole('dialog', { name: 'スレッドのメニュー' }).getByRole('button', { name: 'ワークフローを始める' }).tap();
  const dialog = page.getByRole('dialog', { name: 'ワークフローを始める' });
  await dialog.getByRole('combobox', { name: '既定の実行設定' }).selectOption('asks');
  // The scripted `claude` asks to run the command named after `permit:`.
  await dialog.getByRole('textbox', { name: '依頼文' }).fill('permit:ls で中身を確かめる');
  await dialog.getByRole('button', { name: '始める', exact: true }).tap();
  await expect(page.getByRole('button', { name: '確認の項目を開く' })).toBeVisible({ timeout: 90_000 });
  // A slow phone: the history is written in the same order, however long each step takes.
  await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await page.getByRole('button', { name: '確認の項目を開く' }).tap();

  await expect(detail(page).getByRole('radio', { name: '1 回だけ' })).toBeVisible();
  // The item is on screen before its entry is written, on a slow phone noticeably so: "back" is pressed after that.
  await expect.poll(() => page.evaluate(() => (history.state as { usr?: { mobileDetail?: { list: string } } }).usr?.mobileDetail?.list)).toBe(`actions:${id}`);
  expect(await tooSmall(detail(page))).toEqual([]);
  await noSideways(page);
  await back(page);
  await expectList(page);
  await back(page);
  await expect(page.getByRole('button', { name: '確認の項目を開く' })).toBeVisible();
  await page.context().close();
});

/** Whether all of it is on screen above the band at the bottom. */
const aboveBand = (field: Locator, band: Locator) => async () => {
  const [one, other] = [await field.boundingBox(), await band.boundingBox()];
  return one !== null && other !== null && one.y >= 0 && one.y + one.height <= other.y + 0.5;
};

/** Only the visual viewport gets smaller, as with a phone's keyboard. */
const keyboardUp = (page: Page, height: number) => page.evaluate((seen) => {
  Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => seen });
  window.visualViewport!.dispatchEvent(new Event('resize'));
}, height);

for (const [width, height, seen] of [[390, 780, 420], [320, 568, 284]] as const) {
  test(`shows the whole field being written in above the send button with the keyboard up, at ${width}x${height}`, async ({ browser }) => {
    const thread = await threadWithActions(`鍵盤の仕事 ${width}`, [`鍵盤 ${width}`]);
    const page = await phone(browser, thread);
    await page.setViewportSize({ width, height });
    await toActions(page);
    await listRow(page, `鍵盤 ${width}`).tap();
    const field = detail(page).getByRole('textbox');
    const band = detail(page).locator('.action-detail-send');
    await field.tap();
    await keyboardUp(page, seen);
    await expect.poll(aboveBand(field, band)).toBe(true);
    await page.keyboard.type('a');
    await expect.poll(aboveBand(field, band)).toBe(true);
    await page.context().close();
  });
}

for (const [width, height] of [[375, 553], [320, 568], [390, 664]] as const) {
  test(`keeps the send button whole and some of the text to be read on a short phone, at ${width}x${height}`, async ({ browser }) => {
    const title = `低C ${width}: 設定の画面を開いたときに、保存の前の値が一瞬だけ出る問題を、この版で直すか、次の版に回すかを決めてください`;
    const { id } = await post<{ id: number }>('/threads', { title: `低い画面 ${width}`, projectId: hub.projectId });
    await post(`/threads/${id}/actions`, {
      requestId: randomUUID(), kind: 'confirm', title, irreversible: true,
      options: ['進める', 'やめる', '後で決める', '別の人に聞く', 'もう一度調べる'].map((label, at) => ({ id: `o${at}`, label })), recommended: 'o0',
      evidence: [{ type: 'quote', source: '見本の本文', text: Array.from({ length: 12 }, (_, n) => `見本の根拠の ${n + 1} 行目`).join('\n\n') }],
    });
    const page = await phone(browser, id);
    await page.setViewportSize({ width, height });
    await toActions(page);
    await listRow(page, `低C ${width}`).tap();
    const send = detail(page).getByRole('button', { name: '送る' });
    await expect(send).toBeInViewport({ ratio: 1 });
    // The whole of its height is its own to press: neither the menu nor anything else lies over an edge of it.
    expect(await send.evaluate((button) => {
      const box = button.getBoundingClientRect();
      return box.height >= 43.5 && [box.top + 2, box.bottom - 2].every((y) => button.contains(document.elementFromPoint(box.left + box.width / 2, y)));
    })).toBe(true);
    // Three lines of the text between the top of what scrolls and the band.
    expect(await detail(page).evaluate((section) => {
      const text = section.querySelector('.action-detail-scroll')!.getBoundingClientRect();
      const band = section.querySelector('.action-detail-send')!.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(section).lineHeight);
      return (Math.min(text.bottom, band.top) - text.top) / line;
    })).toBeGreaterThanOrEqual(3);
    await noSideways(page);
    await page.context().close();
  });
}

test('lets the list and its head scroll on a phone on its side, a whole row between the tabs and the send bar', async ({ browser }) => {
  const thread = await threadWithActions('横向きの仕事', ['横向き 1', '横向き 2']);
  const page = await phone(browser, thread);
  await page.setViewportSize({ width: 640, height: 360 });
  await toActions(page);
  // The thread behind keeps a list of its own, among its tabs: the one on screen is meant.
  const target = page.locator('.action-row', { hasText: '横向き 2' }).filter({ visible: true });
  await target.evaluate((row) => row.scrollIntoView({ block: 'center' }));
  expect(await target.evaluate((row) => {
    const box = row.getBoundingClientRect();
    return [box.top + 2, box.bottom - 2].every((y) => row.contains(document.elementFromPoint(box.left + 20, y)));
  })).toBe(true);
  // The list is where it was left, after its item.
  const scrolled = () => page.locator('.actions-list').filter({ visible: true }).evaluate((element) => element.scrollTop);
  const before = await scrolled();
  expect(before).toBeGreaterThan(0);
  await listRow(page, '横向き 2').tap();
  await expectDetail(page, '横向き 2');
  await back(page);
  await expectList(page);
  expect(await scrolled()).toBe(before);
  await page.context().close();
});

test('ticks a box of a to-do beside its words, and not from the empty end of the line', async ({ browser }) => {
  const { id } = await post<{ id: number }>('/threads', { title: '箱の仕事', projectId: hub.projectId });
  await post(`/threads/${id}/actions`, {
    requestId: randomUUID(), kind: 'todo', title: '箱の ToDo', irreversible: false,
    detail: '- [ ] 見たことを確かめる\n- [ ] 次へ進む\n\n1. [ ] 番号の一つ目\n2. [ ] 番号の二つ目', evidence: [{ type: 'reason', text: '見本の理由' }],
  });
  const page = await phone(browser, id);
  await toActions(page);
  await page.getByRole('tablist', { name: '確認と ToDo' }).getByRole('tab', { name: /^ToDo/ }).tap();
  await listRow(page, '箱の ToDo').tap();
  const boxes = detail(page).locator('.md-task-box');
  await expect(boxes).toHaveCount(4);
  for (const box of await boxes.all()) {
    // The middle of the box lies within the line its words are on.
    expect(await box.evaluate((input) => {
      const walker = document.createTreeWalker(input.closest('li')!, NodeFilter.SHOW_TEXT);
      let words = walker.nextNode()!;
      // Its words, not the number of a numbered list.
      while (!/確かめる|進む|つ目/.test(words.textContent!)) words = walker.nextNode()!;
      const range = document.createRange();
      range.selectNodeContents(words);
      const line = range.getClientRects()[0];
      const own = input.getBoundingClientRect();
      const middle = own.top + own.height / 2;
      return middle >= line.top && middle <= line.bottom && own.right <= line.left + 1;
    })).toBe(true);
    const line = (await box.boundingBox())!;
    const scroll = (await detail(page).locator('.action-detail-scroll').boundingBox())!;
    await page.touchscreen.tap(scroll.x + scroll.width - 40, line.y + line.height / 2);
    await expect(box).not.toBeChecked();
  }
  await boxes.first().tap();
  await expect(boxes.first()).toBeChecked();
  await page.context().close();
});
