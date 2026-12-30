// "+" → Browser inside a thread of the new screen, by a finger. The hub is real; what it says of its browsers, and the
// picture of one, are stood in for, so that no browser is started.
import { test, expect } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

test('opens the browser a finger is on although one more is listed before it is lifted, at 390px', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  const groups = ['first'];
  await page.route('**/api/browser/status?*', (route) => route.fulfill({
    json: { running: true, clientCount: 0, pages: groups.map((group) => ({ id: `${group}/t1`, group, clientCount: 0, url: `http://${group}.test/` })) },
  }));
  await page.routeWebSocket(/[?&]mode=browser/, () => {});
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '画面を見る', projectId: hub.projectId }) });
  await page.clock.install();
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).tap();
  await page.getByRole('dialog', { name: 'タブを追加' }).getByRole('button', { name: 'ブラウザ' }).tap();

  const picker = page.getByRole('dialog', { name: 'ブラウザを開く' });
  const row = picker.getByRole('button', { name: /first\.test/ });
  await row.tap({ trial: true });
  const box = (await row.boundingBox())!;
  const touch = await context.newCDPSession(page);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  // The list is read again, with one that sorts in front.
  groups.unshift('added');
  await page.clock.runFor(31_000);
  await expect(picker.getByRole('button', { name: /added\.test/ })).toBeVisible();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.clock.runFor(1_000);

  await expect(picker).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'ブラウザ' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `azito.frame.next.thread.${id}`)).toContain('"groupId":"first"');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await context.close();
});
