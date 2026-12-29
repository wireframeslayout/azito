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
