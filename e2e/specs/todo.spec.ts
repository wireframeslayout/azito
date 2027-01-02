// The to-dos of the new screen: read, said done, taken back and found among what is over, through a real hub.
import { randomUUID } from 'node:crypto';
import type { Harness } from '../fixtures/harness';
import { test, expect } from '../fixtures/test';

test.use({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] });

const COMMAND = 'echo one\n\techo two';

async function makeTodo(harness: Harness, name: string, title: string) {
  const projectId = await harness.createProject(name);
  const { id: threadId } = await harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: `${title}のスレッド`, projectId }) });
  const { id } = await harness.api<{ id: number }>(`/threads/${threadId}/actions`, {
    method: 'POST',
    body: JSON.stringify({
      requestId: randomUUID(), kind: 'todo', title, irreversible: false, evidence: [{ type: 'reason', text: '確かめ' }],
      detail: `- [ ] 文面を写す\n\n  \`\`\`sh\n${COMMAND.replace(/^/gm, '  ')}\n  \`\`\``,
    }),
  });
  return { threadId, id };
}

test('a to-do is read, copied from, said done, taken back, said done again and found among what is over', async ({ app, harness }) => {
  test.setTimeout(90_000);
  const { threadId, id } = await makeTodo(harness, 'e2e-todo', 'メールを送る');
  await app.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  await app.goto(`${harness.baseUrl}/?thread=${threadId}`);
  await app.getByRole('button', { name: 'スレッドのメニュー' }).click();
  await app.getByRole('menuitem', { name: 'このスレッドのアクション' }).click();
  await app.getByRole('tab', { name: 'ToDo 1' }).click();
  // The thread behind keeps a list of its own, beside its conversations: the one on screen is meant.
  await app.locator('.action-row-read', { hasText: 'メールを送る' }).filter({ visible: true }).click();

  const detail = app.getByRole('region', { name: '詳細' });
  await detail.getByRole('button', { name: 'コピー' }).click();
  await expect.poll(() => app.evaluate(() => navigator.clipboard.readText())).toBe(COMMAND);
  await detail.getByRole('checkbox', { name: '文面を写す' }).check();
  await detail.getByRole('textbox', { name: '一言（省けます）' }).fill('送りました');
  // Twice in a row, where "undo" comes to stand: the second press takes nothing back.
  await detail.getByRole('button', { name: '済みにする' }).dblclick();
  await expect(detail.getByRole('button', { name: '取り消す' })).toBeVisible();
  await app.waitForTimeout(600);
  await detail.getByRole('button', { name: '取り消す' }).click();
  await expect(detail.getByRole('button', { name: '済みにする' })).toBeVisible();
  await expect(detail.getByRole('checkbox', { name: '文面を写す' })).toBeChecked();
  await detail.getByRole('button', { name: '済みにする' }).click();
  await expect.poll(async () => (await harness.api<{ state: string }>(`/actions/${id}`)).state, { timeout: 20_000 }).toBe('done');

  await app.getByRole('tab', { name: '済んだもの' }).click();
  const row = app.locator('.action-closed-row', { hasText: 'メールを送る' });
  await expect(row).toContainText('送りました');
  await expect(row).toContainText('記録しました（会話はありません）');

  await app.setViewportSize({ width: 320, height: 800 });
  await expect(row).toBeVisible();
  expect(await app.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  expect(await app.locator('.action-closed-scroll').evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(false);
});

test.describe('a narrow touch screen', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  test('a to-do whose content changes while a finger is on the button is not said done', async ({ app, harness }) => {
    const { threadId, id } = await makeTodo(harness, 'e2e-todo-touch', '指で済ませる');
    await app.addInitScript((thread) => {
      localStorage.setItem('azito.workspaceFrame', 'next');
      localStorage.setItem('azito.frame.next.tabs', JSON.stringify({
        v: 1, activeId: `actions:${thread}`, tabs: [{ id: `actions:${thread}`, kind: 'actions', title: null, openerId: null, data: { threadId: thread } }],
      }));
    }, threadId);
    await app.goto(harness.baseUrl);
    await app.getByRole('tab', { name: 'ToDo 1' }).tap();
    await app.locator('.action-row-read', { hasText: '指で済ませる' }).tap();
    const detail = app.getByRole('region', { name: '詳細' });
    const button = detail.getByRole('button', { name: '済みにする' });
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');
    const box = (await button.boundingBox())!;
    const finger = await app.context().newCDPSession(app);
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await harness.api(`/actions/${id}`, { method: 'PATCH', body: JSON.stringify({ rev: 1, title: '指で済ませる（直した）' }) });
    await expect(detail.getByRole('heading', { level: 3 })).toHaveText('指で済ませる（直した）');
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(detail).toContainText('内容が変わりました');
    // Past the time an answer is held: nothing was sent.
    await app.waitForTimeout(6_000);
    expect((await harness.api<{ state: string }>(`/actions/${id}`)).state).toBe('open');
  });
});
