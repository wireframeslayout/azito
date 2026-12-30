// The activity of a thread: what a conversation did shows under the header's button, is pinned into the thread's tabs, and
// comes back after a reload.
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
/** A light theme over the whole app, for the screenshots. */
const LIGHT = {
  version: 1,
  global: {
    presetId: 'custom', name: 'light',
    palette: { background: '#ffffff', foreground: '#1f2328', cursor: '#0969da' },
    background: { scope: 'app', mode: 'none' },
    uiBorder: '#d0d7de',
  },
  customThemes: {}, projectOverrides: {},
};

async function activityOf(page: Page, light: boolean): Promise<void> {
  await page.addInitScript(([token, theme]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    if (theme) localStorage.setItem('azito-terminal-theme', theme);
  }, [hub.harness.uiToken, light ? JSON.stringify(LIGHT) : ''] as const);
}

test('a thread tells what it did, under its button and in a pinned tab', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await activityOf(page, false);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: 'まとめ', projectId: hub.projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill('ひとこと');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  await hub.harness.api(`/threads/${id}/references`, {
    method: 'POST', body: JSON.stringify({ kind: 'url', target: { url: 'https://example.com/design' }, title: '設計の資料', artifact: true }),
  });

  const button = page.getByRole('button', { name: 'アクティビティ', exact: true });
  await button.click();
  const panel = page.getByRole('dialog', { name: 'アクティビティ' });
  await expect(panel.getByText(/返事が終わりました/)).toBeVisible();
  await expect(panel.getByRole('link', { name: /設計の資料/ }).first()).toBeVisible();
  await shot(page, 'dark-1440-popover');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(button).toBeFocused();

  await button.press('Enter');
  await panel.getByRole('button', { name: '右に固定' }).click();
  await expect(panel).toHaveCount(0);
  const pinned = page.getByRole('tablist', { name: '右のタブ' }).getByRole('tab', { name: /アクティビティ/ });
  await expect(pinned).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'アクティビティ' })).toBeVisible();
  await shot(page, 'dark-1440-pinned');

  await page.reload();
  await expect(pinned).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(/返事が終わりました/)).toBeVisible();

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await button.click();
    await expect(panel.getByText(/返事が終わりました/)).toBeVisible();
    await expect(panel.getByRole('button', { name: '右に固定' })).toHaveCount(0);
    await expect.poll(() => noSideScroll(page)).toBe(true);
    await shot(page, `dark-${width}-sheet`);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  }

  if (!process.env.SHOTS_DIR) return;
  const light = await page.context().newPage();
  await activityOf(light, true);
  for (const width of [1440, 390, 320]) {
    await light.setViewportSize({ width, height: width === 1440 ? 900 : 800 });
    await light.goto(`${hub.harness.baseUrl}/?thread=${id}`);
    await light.getByRole('button', { name: 'アクティビティ', exact: true }).click();
    const sheet = light.getByRole('dialog', { name: 'アクティビティ' });
    await expect(sheet.getByText(/返事が終わりました/)).toBeVisible();
    await shot(light, `light-${width}`);
    await light.keyboard.press('Escape');
  }
});

test('a finger opens the link it pressed although another comes to its place, at 390px', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ viewport: { width: 390, height: 800 }, hasTouch: true, serviceWorkers: 'block' });
  // The pages outside are not asked for.
  await context.route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: 'outside' }));
  const page = await context.newPage();
  await activityOf(page, false);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '押し違い', projectId: hub.projectId }) });
  const add = (name: string) => hub.harness.api(`/threads/${id}/references`, {
    method: 'POST', body: JSON.stringify({ kind: 'url', target: { url: `https://example.com/${name}` }, title: `資料 ${name}`, artifact: true }),
  });
  await add('first');
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('button', { name: 'アクティビティ', exact: true }).tap();
  const panel = page.getByRole('dialog', { name: 'アクティビティ' });
  const first = panel.getByRole('link', { name: /資料 first/ }).first();
  await expect(first).toBeVisible();
  // Past the sheet's way up, and past the time a read waits after the last one.
  await page.waitForTimeout(1_500);
  const box = (await first.boundingBox())!;
  const touch = await context.newCDPSession(page);
  const opened = context.waitForEvent('page');
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await add('second');
  // Shorter than a long press, which would be no tap.
  await page.waitForTimeout(250);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  expect((await opened).url()).toBe('https://example.com/first');
  await expect(panel.getByRole('link', { name: /資料 second/ }).first()).toBeVisible();
  await context.close();
});
