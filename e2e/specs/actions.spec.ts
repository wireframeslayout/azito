// The list of actions of the new screen: choosing in the rows, sending them together and taking some back, through a real hub.
import { randomUUID } from 'node:crypto';
import { test, expect } from '../fixtures/test';

test.use({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });

test('choose eight, send them, take two back: six are answered in the ledger', async ({ app, harness }) => {
  test.setTimeout(90_000);
  const projectId = await harness.createProject('e2e-actions');
  const { id: threadId } = await harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '確かめのスレッド', projectId }) });
  const ids: number[] = [];
  for (let n = 1; n <= 16; n += 1) {
    const made = await harness.api<{ id: number }>(`/threads/${threadId}/actions`, {
      method: 'POST',
      body: JSON.stringify({
        requestId: randomUUID(), kind: 'confirm', title: `確認 ${String(n).padStart(2, '0')}`, irreversible: false,
        options: [{ id: 'a', label: `進める ${n}` }, { id: 'b', label: `やめる ${n}` }], recommended: 'a',
        evidence: [{ type: 'reason', text: '確かめ' }],
      }),
    });
    ids.push(made.id);
  }
  await app.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  await app.goto(harness.baseUrl);
  await app.getByRole('button', { name: /^アクション/ }).click();

  const row = (n: number) => app.locator('.action-row', { hasText: `確認 ${String(n).padStart(2, '0')}` });
  // A screen of this height holds 14 rows or more.
  await expect(row(14)).toBeInViewport({ ratio: 1 });

  for (let n = 1; n <= 8; n += 1) await row(n).getByRole('button', { name: new RegExp(`進める ${n}$`) }).click();
  await app.getByRole('button', { name: '8 件を送信' }).click();
  await row(1).getByRole('button', { name: '取り消す' }).click();
  await row(2).getByRole('button', { name: '取り消す' }).click();
  await expect(row(1).getByRole('button', { name: /進める 1$/ })).toHaveAttribute('aria-pressed', 'true');
  // The keyboard stays in the row whose answer was taken back.
  await expect(row(2).getByRole('button', { name: /進める 2$/ })).toBeFocused();

  const states = () => Promise.all(ids.slice(0, 8).map(async (id) => (await harness.api<{ state: string }>(`/actions/${id}`)).state));
  await expect.poll(states, { timeout: 20_000 }).toEqual(['open', 'open', ...Array.from({ length: 6 }, () => 'done')]);
  await expect(app.getByRole('button', { name: '2 件を送信' })).toBeVisible();

  await app.setViewportSize({ width: 320, height: 800 });
  await expect(row(1)).toBeVisible();
  expect(await app.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  expect(await app.locator('.actions-scroll').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(false);

  // The other two ways in: a thread's menu, and the sidebar while a global page is shown.
  await app.setViewportSize({ width: 1280, height: 900 });
  await app.goto(`${harness.baseUrl}/?thread=${threadId}`);
  await app.getByRole('button', { name: 'スレッドのメニュー' }).click();
  await app.getByRole('menuitem', { name: 'このスレッドのアクション' }).click();
  await expect(app.getByRole('heading', { name: `アクション #${threadId}` })).toBeVisible();
  await app.goto(`${harness.baseUrl}/projects`);
  await app.getByRole('navigation', { name: '行き先' }).getByRole('button', { name: /^アクション/ }).click();
  await expect(app.getByRole('heading', { name: 'アクション', exact: true })).toBeVisible();
});

test('the list of everything and a thread\'s, side by side, agree on what was chosen', async ({ app, harness }) => {
  const projectId = await harness.createProject('e2e-actions-split');
  const { id: threadId } = await harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '左右で見るスレッド', projectId }) });
  for (let n = 1; n <= 2; n += 1) {
    await harness.api(`/threads/${threadId}/actions`, {
      method: 'POST',
      body: JSON.stringify({
        requestId: randomUUID(), kind: 'confirm', title: `左右の確認 ${n}`, irreversible: false,
        options: [{ id: 'a', label: `通す ${n}` }, { id: 'b', label: `止める ${n}` }], recommended: 'a',
        evidence: [{ type: 'reason', text: '確かめ' }],
      }),
    });
  }
  await app.addInitScript((thread) => {
    localStorage.setItem('azito.workspaceFrame', 'next');
    const tab = (id: string, data: object) => ({ id, kind: 'actions', title: null, openerId: null, data });
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({
      v: 1, activeId: `actions:${thread}`, tabs: [tab('actions', {}), tab(`actions:${thread}`, { threadId: thread })],
    }));
  }, threadId);
  await app.goto(harness.baseUrl);
  await app.getByRole('button', { name: '右に分ける' }).click();

  const panels = app.getByRole('tabpanel');
  await expect(panels).toHaveCount(2);
  const pane = (name: string) => panels.filter({ has: app.getByRole('heading', { name, exact: true }) });
  const all = pane('アクション');
  const own = pane(`アクション #${threadId}`);
  // What the other tests of this hub left open is in the list of everything too; the thread's has its own two.
  await all.getByRole('button', { name: /通す 1$/ }).click();
  await expect(own.getByRole('button', { name: /通す 1$/ })).toHaveAttribute('aria-pressed', 'true');
  await own.getByRole('button', { name: /通す 2$/ }).click();
  await expect(all.getByRole('button', { name: /通す 2$/ })).toHaveAttribute('aria-pressed', 'true');
  for (const side of [all, own]) await expect(side.getByRole('button', { name: '2 件を送信' })).toBeVisible();

  await own.getByRole('button', { name: '2 件を送信' }).click();
  for (const side of [all, own]) await expect(side.getByRole('button', { name: '2 件を取り消す' })).toBeVisible();
  await all.getByRole('button', { name: '2 件を取り消す' }).click();
  for (const side of [all, own]) await expect(side.getByRole('button', { name: '2 件を送信' })).toBeVisible();
});

test.describe('a narrow touch screen', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  test('a finger on a row still hits that row when one above it goes while it is pressed', async ({ app, harness }) => {
    const projectId = await harness.createProject('e2e-actions-touch');
    const { id: threadId } = await harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '指で答えるスレッド', projectId }) });
    const ids: number[] = [];
    for (let n = 1; n <= 4; n += 1) {
      const made = await harness.api<{ id: number }>(`/threads/${threadId}/actions`, {
        method: 'POST',
        body: JSON.stringify({
          requestId: randomUUID(), kind: 'confirm', title: `指の確認 ${n}`, irreversible: false,
          options: [{ id: 'a', label: `進める ${n}` }, { id: 'b', label: `やめる ${n}` }], recommended: 'a',
          evidence: [{ type: 'reason', text: '確かめ' }],
        }),
      });
      ids.push(made.id);
    }
    await app.addInitScript((thread) => {
      localStorage.setItem('azito.workspaceFrame', 'next');
      localStorage.setItem('azito.frame.next.tabs', JSON.stringify({
        v: 1, activeId: `actions:${thread}`, tabs: [{ id: `actions:${thread}`, kind: 'actions', title: null, openerId: null, data: { threadId: thread } }],
      }));
    }, threadId);
    await app.goto(harness.baseUrl);
    const choice = (n: number) => app.getByRole('button', { name: new RegExp(`進める ${n}$`) });
    const box = (await choice(2).boundingBox())!;
    const finger = await app.context().newCDPSession(app);
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await harness.api(`/actions/${ids[0]}/withdraw`, { method: 'POST', body: JSON.stringify({ reason: '確かめ' }) });
    // The list has read it: the row above says it is gone.
    await expect(app.locator('.action-row', { hasText: '指の確認 1' })).toContainText('答えが出ました');
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await expect(choice(2)).toHaveAttribute('aria-pressed', 'true');
    await expect(app.locator('.choice-button[aria-pressed="true"]')).toHaveCount(1);
  });
});

test('thirty are answered with the keyboard alone, with a note written through an input method', async ({ app, harness }) => {
  test.setTimeout(180_000);
  const projectId = await harness.createProject('e2e-actions-keys');
  const { id: threadId } = await harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: 'キーで答えるスレッド', projectId }) });
  const ask = (n: number) => harness.api<{ id: number }>(`/threads/${threadId}/actions`, {
    method: 'POST',
    body: JSON.stringify({
      requestId: randomUUID(), kind: 'confirm', title: `キーの確認 ${String(n).padStart(2, '0')}`, irreversible: false,
      options: [{ id: 'a', label: `通す ${n}` }, { id: 'b', label: `止める ${n}` }], recommended: 'a',
      evidence: [{ type: 'reason', text: '確かめ' }],
    }),
  });
  const ids: number[] = [];
  for (let n = 1; n <= 30; n += 1) ids.push((await ask(n)).id);
  await app.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  // The thread's own list: the harness keeps what the tests before this one asked.
  await app.goto(`${harness.baseUrl}/?thread=${threadId}`);
  await app.getByRole('button', { name: 'スレッドのメニュー' }).click();
  await app.getByRole('menuitem', { name: 'このスレッドのアクション' }).click();

  const rows = app.locator('.action-row');
  await expect(rows).toHaveCount(30);
  await rows.first().focus();
  for (let n = 0; n < 30; n += 1) {
    await app.keyboard.press(n % 2 === 0 ? '1' : '2');
    if (n < 29) await app.keyboard.press('ArrowDown');
  }
  await expect(app.getByRole('button', { name: '30 件を送信' })).toBeVisible();

  // A conversion goes on while the list is read again.
  await app.keyboard.press('n');
  const field = app.getByRole('textbox', { name: '「キーの確認 30」の補足' });
  await expect(field).toBeFocused();
  const input = await app.context().newCDPSession(app);
  await input.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
  await ask(31);
  await expect(rows).toHaveCount(31);
  await input.send('Input.insertText', { text: '日本' });
  await expect(field).toHaveValue('日本');
  await app.keyboard.press('Escape');
  await expect(rows.nth(29)).toBeFocused();

  // Enter opens the row, and the focus comes back to it.
  await app.keyboard.press('Enter');
  await expect(app.getByRole('dialog')).toContainText('キーの確認 30');
  await app.keyboard.press('Escape');
  await expect(rows.nth(29)).toBeFocused();

  await app.keyboard.press('Control+Enter');
  await app.getByRole('button', { name: /件を取り消す$/ }).click();
  await expect(app.getByRole('button', { name: '30 件を送信' })).toBeVisible();
  await rows.nth(29).focus();
  await app.keyboard.press('Control+Enter');
  const answered = async () => (await Promise.all(ids.map((id) => harness.api<{ state: string }>(`/actions/${id}`)))).filter((action) => action.state !== 'open').length;
  await expect.poll(answered, { timeout: 40_000 }).toBe(30);
  expect(await harness.api<{ answer: unknown }>(`/actions/${ids[29]}`)).toMatchObject({ answer: { action: 'choose', optionId: 'b', comment: '日本' } });
});
