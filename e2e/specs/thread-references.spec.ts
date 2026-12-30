// The tab of a thread's references: added from the activity, taken out in another browser tab, 500 of them, and a phone
// where a row arrives while a finger is on another.
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const rows = (page: Page) => page.locator('.reference-row').filter({ visible: true });

async function makeThread(title: string): Promise<number> {
  return (await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title, projectId: hub.projectId }) })).id;
}

const add = (threadId: number, name: string) => hub.harness.api(`/threads/${threadId}/references`, {
  method: 'POST', body: JSON.stringify({ kind: 'url', target: { url: `https://example.com/${name}` }, title: name }),
});

async function openReferences(page: Page, threadId: number): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/?thread=${threadId}`);
  await page.getByRole('button', { name: 'アクティビティ' }).filter({ visible: true }).click();
  await page.locator('[data-section="references"]').getByRole('button', { name: 'すべて表示' }).click();
  await expect(page.getByRole('heading', { name: '参照とメモ', level: 2 })).toBeVisible();
}

test('a URL added here and removed in another browser tab is gone here too', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const threadId = await makeThread('参照の確かめ');
  await openReferences(page, threadId);

  await page.getByRole('button', { name: '参照を追加' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('https://example.com/design');
  await dialog.getByRole('button', { name: '追加', exact: true }).click();
  await expect(rows(page)).toHaveCount(1);
  await shot(page, 'references-wide');

  const other = await context.newPage();
  await openReferences(other, threadId);
  await other.getByRole('button', { name: 'example.com/design の操作' }).click();
  await other.getByRole('menuitem', { name: '外す' }).click();
  await other.getByRole('alertdialog').getByRole('button', { name: '外す' }).click();
  await expect(rows(other)).toHaveCount(0);

  await page.bringToFront();
  await page.getByRole('heading', { name: '参照とメモ', level: 2 }).hover();
  await expect(rows(page)).toHaveCount(0);
});

test('500 references are filtered at once, and nothing sticks out at 320px', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const threadId = await makeThread('たくさんの参照');
  for (let i = 1; i <= 500; i++) await add(threadId, `item-${i}-${'x'.repeat(i === 500 ? 180 : 0)}`);
  await openReferences(page, threadId);
  await expect(rows(page)).toHaveCount(500);
  await page.getByRole('textbox', { name: '参照を絞り込む' }).fill('item-499-');
  await expect(rows(page)).toHaveCount(1, { timeout: 3_000 });
  await page.getByRole('textbox', { name: '参照を絞り込む' }).fill('');
  await page.setViewportSize({ width: 320, height: 800 });
  await rows(page).last().scrollIntoViewIfNeeded();
  await expect.poll(() => noSideScroll(page)).toBe(true);
  await shot(page, 'references-320');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  test('a row taken out under the finger does not let another one be opened', async ({ page, context }) => {
    const threadId = await makeThread('指で押す');
    await add(threadId, 'first');
    await add(threadId, 'second');
    await openReferences(page, threadId);
    await expect(rows(page)).toHaveCount(2);
    const opened: string[] = [];
    context.on('page', (popup) => opened.push(popup.url()));

    const box = (await rows(page).first().boundingBox())!;
    const touch = await context.newCDPSession(page);
    const point = { x: box.x + box.width / 3, y: box.y + box.height / 2 };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    const [{ id }] = await hub.harness.api<{ id: number }[]>(`/threads/${threadId}/references`);
    await hub.harness.api(`/threads/${threadId}/references/${id}`, { method: 'DELETE' });
    // The row keeps its place, so the finger is lifted on it and not on the one below.
    await expect(page.locator('.reference-row.is-gone')).toHaveCount(1);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(500);
    expect(opened).toEqual([]);
    await shot(page, 'references-phone');
    await expect.poll(() => noSideScroll(page)).toBe(true);
  });
});
