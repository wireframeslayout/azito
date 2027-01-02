// The menu of a row of the thread list and the archive of threads, through a real hub and a scripted `claude`.
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
const thread = (title: string) => post<{ id: number }>('/threads', { title, projectId: hub.projectId });
const tree = (page: Page) => page.getByRole('tree', { name: 'スレッド' });
const bottom = (page: Page, name: RegExp) => page.getByRole('navigation', { name: '下のメニュー' }).getByRole('button', { name });
const row = (page: Page, name: string) => tree(page).getByRole('treeitem', { name: new RegExp(name) });
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
const signIn = (page: Page, openThreads: number[] = []) => page.addInitScript(([token, open]) => {
  sessionStorage.setItem('azito_ui_token', token as string);
  localStorage.setItem('azito-language', 'ja');
  localStorage.setItem('azito.workspaceFrame', 'next');
  localStorage.setItem('azito.frame.next.sidebar', JSON.stringify({ v: 1, openThreads: open }));
}, [hub.harness.uiToken, openThreads] as const);

test('archives a thread from its row, and restores it from the archive with its conversation', async ({ page }) => {
  test.setTimeout(120_000);
  const { id } = await thread('しまって戻す仕事');
  await signIn(page);
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('textbox', { name: '最初の発言' }).fill('ひとつめ');
  await page.getByRole('button', { name: '開始' }).click();
  await page.getByRole('alertdialog', { name: 'このフォルダーを信頼しますか' }).getByRole('button', { name: '信頼する' }).click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  await page.getByRole('button', { name: /を閉じる/ }).click();

  await row(page, 'しまって戻す仕事').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'アーカイブする' }).click();
  const ask = page.getByRole('alertdialog', { name: 'アーカイブする' });
  await expect(ask).toContainText('しまって戻す仕事');
  await ask.getByRole('button', { name: 'アーカイブする' }).click();
  await expect(row(page, 'しまって戻す仕事')).toHaveCount(0);

  await page.getByRole('button', { name: 'スレッドの一覧のメニュー' }).click();
  await page.getByRole('menuitem', { name: 'アーカイブを見る' }).click();
  const archive = page.getByRole('tabpanel').filter({ visible: true });
  await expect(archive.getByRole('listitem')).toContainText('しまって戻す仕事');
  await page.setViewportSize({ width: 320, height: 720 });
  expect(await overflows(page)).toBe(false);
  await page.setViewportSize({ width: 1280, height: 720 });

  await archive.getByRole('button', { name: '元に戻す' }).click();
  await expect(archive.getByText('アーカイブしたスレッドはありません')).toBeVisible();
  await row(page, 'しまって戻す仕事').click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
});

test('keeps the menu and the archiving on the row a finger is held on although a thread arrives meanwhile, at 390px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await thread('指の下の仕事');
  await signIn(page);
  await page.goto(hub.harness.baseUrl);
  await bottom(page, /^スレッド/).tap();
  await row(page, '指の下の仕事').tap({ trial: true });
  const box = (await row(page, '指の下の仕事').boundingBox())!;
  const touch = await context.newCDPSession(page);
  // A newer thread, which would take the first place, is read while the finger is down.
  let letThrough = () => {};
  const gate = new Promise<void>((resolve) => { letThrough = resolve; });
  let held = 0;
  await page.route('**/api/threads?*', async (route) => {
    held += 1;
    await gate;
    await route.continue();
  });
  await thread('あとから来た仕事');
  await expect.poll(() => held).toBeGreaterThan(0);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + 40, y: box.y + box.height / 2 }] });
  const listed = page.waitForResponse((res) => res.url().includes('/api/threads?') && res.ok());
  letThrough();
  await (await listed).finished();
  const sheet = page.getByRole('dialog', { name: '指の下の仕事' });
  await expect(sheet).toBeVisible();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  await sheet.getByRole('button', { name: 'アーカイブする' }).tap();
  const ask = page.getByRole('alertdialog', { name: 'アーカイブする' });
  await expect(ask).toContainText('指の下の仕事');
  await expect(ask).not.toContainText('あとから来た仕事');
  await ask.getByRole('button', { name: 'アーカイブする' }).tap();
  await expect(row(page, '指の下の仕事')).toHaveCount(0);
  await expect(row(page, 'あとから来た仕事')).toBeVisible();
  expect(await overflows(page)).toBe(false);
  await context.close();
});

test('restores only the thread a finger is on although the archive grows meanwhile, also when tapped twice, at 390px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  const archive = async (title: string) => {
    const { id } = await thread(title);
    await post(`/threads/${id}/archive`, {});
  };
  await archive('下の行のしまった仕事');
  await archive('指で戻す仕事');
  await signIn(page);
  await page.goto(hub.harness.baseUrl);
  await bottom(page, /^スレッド/).tap();
  await page.getByRole('button', { name: 'スレッドの一覧のメニュー' }).tap();
  await page.getByRole('button', { name: 'アーカイブを見る' }).tap();
  // A phone has no row of tabs that would name the panel.
  const item = (title: string) => page.locator('.next-tab-panel').filter({ visible: true }).getByRole('listitem').filter({ hasText: title });
  const restore = item('指で戻す仕事').getByRole('button', { name: '元に戻す' });
  await restore.tap({ trial: true });
  const box = (await restore.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  // A thread archived now would take the first place, where the finger is.
  const listed = page.waitForResponse((res) => res.url().includes('archived=true') && res.ok());
  await archive('あとからしまった仕事');
  await (await listed).finished();
  await expect(item('あとからしまった仕事')).toBeVisible();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // The second tap of a pair, on the same place.
  await page.touchscreen.tap(point.x, point.y);

  await expect(item('指で戻す仕事')).toContainText('戻しました');
  // Once the list has closed up, only the pressed one is gone from it.
  await expect(item('指で戻す仕事')).toHaveCount(0);
  await expect(item('下の行のしまった仕事')).toHaveCount(1);
  await expect(item('あとからしまった仕事')).toHaveCount(1);
  expect(await overflows(page)).toBe(false);

  await page.setViewportSize({ width: 320, height: 720 });
  const time = item('下の行のしまった仕事').locator('.thread-archive-time');
  expect(await time.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await context.close();
});
