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
