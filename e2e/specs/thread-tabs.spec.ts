// The tabs and panes inside a thread of the new screen: a conversation beside the conversations, kept across a reload,
// dragged between panes, and nothing of a hidden thread seen through the one in front.
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const rowOf = (page: Page, name: string) => page.getByRole('tablist', { name }).getByRole('tab');
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

async function thread(page: Page, title: string): Promise<number> {
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title, projectId: hub.projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill(`${title}の発言`);
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  return id;
}

/** With one conversation there is no row of them: the thread's menu puts it to the right. */
async function openRight(page: Page): Promise<void> {
  await page.locator('.thread-header').filter({ visible: true }).getByRole('button', { name: 'スレッドのメニュー' }).click();
  await page.getByRole('menuitem', { name: '右に開く' }).click();
}

test('tabs inside a thread are split, dragged, brought back and hidden with their thread', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await thread(page, 'ひとつめ');
  // The conversations alone have their row too.
  await expect(page.getByRole('tab', { name: 'チャット', exact: true })).toHaveCount(1);

  await openRight(page);
  await expect(rowOf(page, '左のタブ')).toHaveText([/チャット/]);
  await expect(rowOf(page, '右のタブ')).toHaveCount(1);
  await shot(page, 'wide-split');

  // The divider moves, and the split comes back after a reload as it was.
  const divider = page.getByRole('separator', { name: '区画の境目' });
  await divider.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  const ratio = await divider.getAttribute('aria-valuenow');
  await page.reload();
  await expect(rowOf(page, '右のタブ')).toHaveCount(1);
  await expect(page.getByRole('separator', { name: '区画の境目' })).toHaveAttribute('aria-valuenow', ratio!);

  // A tab inside dragged onto the lower edge of its pane's content, into a third pane under it.
  const second = rowOf(page, '右のタブ').first();
  await page.getByRole('button', { name: '分割をやめる' }).click();
  await expect(rowOf(page, '開いているタブ').filter({ visible: true })).toHaveCount(3);
  const inner = page.locator('.next-tab-split .next-tab-split');
  const box = (await inner.boundingBox())!;
  const chatTab = page.locator('.next-tab-split .next-tab-split .next-tabbar [role="tab"]').last();
  await chatTab.dragTo(inner, { targetPosition: { x: box.width / 2, y: box.height - 20 } });
  await expect(page.getByRole('separator', { name: '区画の境目' })).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(second).toHaveCount(0);
  await shot(page, 'stacked');

  // A second thread: nothing of the first one's tabs shows through, and a tab of the screen is dragged to a pane of its own
  // over the tabs inside.
  await thread(page, 'ふたつめ');
  const hidden = page.getByRole('main').getByText('ひとつめの発言');
  await expect(hidden.filter({ visible: true })).toHaveCount(0);
  await shot(page, 'behind');
  const outer = page.locator('.next-tab-split').first();
  const whole = (await outer.boundingBox())!;
  await page.getByRole('tab', { name: /ひとつめ/ }).first().dragTo(outer, { targetPosition: { x: whole.width - 20, y: whole.height / 2 } });
  await expect(rowOf(page, '右のタブ').filter({ hasText: 'ひとつめ' })).toHaveCount(1);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.getByRole('tab', { name: /ひとつめ/ }).first().click();
    await expect.poll(() => noSideScroll(page)).toBe(true);
    await shot(page, `narrow-${width}`);
    await page.getByRole('tab', { name: 'チャット', exact: true }).filter({ visible: true }).click();
    await expect.poll(() => noSideScroll(page)).toBe(true);
    await shot(page, `narrow-${width}-chat`);
  }
});
