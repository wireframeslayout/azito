// The note of a thread: the same one written in two browser tabs, the keyboard getting out of the editor, a narrow screen,
// and a phone where a version arrives while a finger is on the list.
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

interface Note { body: string; version: number }

async function makeThread(title: string): Promise<number> {
  return (await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title, projectId: hub.projectId }) })).id;
}
const note = (threadId: number) => hub.harness.api<Note>(`/threads/${threadId}/note`);
const writeNote = async (threadId: number, body: string) => {
  const { version } = await note(threadId);
  await hub.harness.api(`/threads/${threadId}/note`, { method: 'PUT', body: JSON.stringify({ body, baseVersion: version }) });
};

async function openNote(page: Page, threadId: number): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/?thread=${threadId}`);
  await page.getByRole('button', { name: 'アクティビティ' }).filter({ visible: true }).click();
  await page.locator('[data-section="references"]').getByRole('button', { name: 'すべて表示' }).click();
  await expect(page.getByRole('heading', { name: 'メモ', level: 3 })).toBeVisible();
}

const field = (page: Page) => page.locator('.note-editor .cm-content');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function startWriting(page: Page): Promise<void> {
  await button(page, '編集').click();
  await expect(field(page)).toBeFocused();
}

test('the later of two browser tabs is shown the difference, and neither text is lost', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const threadId = await makeThread('メモの食い違い');
  await openNote(page, threadId);
  await startWriting(page);
  const other = await context.newPage();
  await other.setViewportSize({ width: 1440, height: 900 });
  await openNote(other, threadId);
  await startWriting(other);

  await page.bringToFront();
  await page.keyboard.type('first tab');
  await other.bringToFront();
  await other.keyboard.type('second tab');
  await page.bringToFront();
  await page.keyboard.press('Control+s');
  await expect.poll(async () => (await note(threadId)).body).toBe('first tab');

  await other.bringToFront();
  await expect(other.getByText('ほかで更新されました（第 1 版）')).toBeVisible();
  await other.keyboard.press('Control+s');
  await expect(other.getByText('ほかで第 1 版に更新されていたため、保存していません。')).toBeVisible();
  await expect(field(other)).toHaveText('second tab');
  await button(other, '変更を比較').click();
  const diff = other.getByRole('dialog');
  await expect(diff).toContainText('first tab');
  await expect(diff).toContainText('second tab');
  await shot(other, 'note-conflict');
  await diff.getByRole('button', { name: '比較を閉じる' }).click();
  await button(other, '自分の内容で保存').click();
  await expect.poll(async () => (await note(threadId)).body).toBe('second tab');
  const first = await hub.harness.api<Note>(`/threads/${threadId}/note/versions/1`);
  expect(first.body).toBe('first tab');
});

test('the keyboard leaves the editor, and nothing sticks out at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const threadId = await makeThread('メモの幅');
  await writeNote(threadId, `# title\n\n${'x'.repeat(300)}`);
  await openNote(page, threadId);
  await startWriting(page);
  await page.getByRole('tab', { name: '並べて表示' }).click();
  await shot(page, 'note-split');
  await field(page).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  await expect(field(page)).not.toBeFocused();

  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.getByRole('tab', { name: '並べて表示' })).toHaveCount(0);
  await expect(field(page)).toContainText('xxxx');
  await expect.poll(() => noSideScroll(page)).toBe(true);
  await shot(page, 'note-320');
  await button(page, '前の版').click();
  await page.getByRole('button', { name: /第 1 版/ }).click();
  await expect(page.getByRole('button', { name: 'この版の内容に戻す' })).toBeVisible();
  await expect.poll(() => noSideScroll(page)).toBe(true);
  await shot(page, 'note-diff-320');
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });

  test('a version that arrives under the finger is not the one that opens', async ({ page, context }) => {
    const threadId = await makeThread('指で版を押す');
    await writeNote(threadId, 'one');
    await writeNote(threadId, 'two');
    await openNote(page, threadId);
    await button(page, '前の版').tap();
    const row = page.getByRole('button', { name: /第 2 版/ });
    await expect(row).toBeVisible();

    const box = (await row.boundingBox())!;
    const touch = await context.newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await writeNote(threadId, 'three');
    await expect(page.getByRole('button', { name: /第 3 版/ })).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // The row kept its place: what was pressed is what opens, or nothing does.
    await expect(page.getByText(/第 \d 版と、いま/)).toHaveText(/第 2 版と、いま/);
    await shot(page, 'note-history-phone');
    await expect.poll(() => noSideScroll(page)).toBe(true);
  });
});

test('an answer of a read that comes while Japanese is being composed does not take the composition away', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const threadId = await makeThread('変換中の読み直し');
  await writeNote(threadId, 'start');
  await openNote(page, threadId);
  await startWriting(page);

  // The section reads first on the notice and the editor then: that second read is held.
  let reads = 0;
  let release = () => {};
  let answered: Promise<unknown> = Promise.resolve();
  await page.route(`**/api/threads/${threadId}/note`, async (route) => {
    if (route.request().method() !== 'GET' || ++reads !== 2) return route.continue();
    await new Promise<void>((resolve) => { release = resolve; });
    await route.continue();
  });
  await writeNote(threadId, 'second');
  await expect.poll(() => reads).toBe(2);
  answered = page.waitForResponse((response) => response.url().endsWith(`/threads/${threadId}/note`));

  const ime = await context.newCDPSession(page);
  await ime.send('Input.imeSetComposition', { text: 'にほんご', selectionStart: 4, selectionEnd: 4 });
  release();
  await answered;
  await page.waitForTimeout(500);
  await expect(field(page)).toContainText('にほんご');
  await expect(page.getByText('ほかで更新されました（第 2 版）')).toBeVisible();
  await ime.send('Input.insertText', { text: '日本語' });
  await expect(field(page)).toContainText('日本語');
  await expect(field(page)).not.toContainText('second');
});
