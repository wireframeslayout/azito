// The form of a new thread on the new screen: one of a project and one across projects, through a real hub and a scripted `claude`.
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

interface Listed { id: number; title: string; projectId: number | null }
const threads = async () => (await hub.harness.api<{ threads: Listed[] }>('/threads')).threads;
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

test('a thread is made from what is said to it, in a project and across projects', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/`);

  await page.getByRole('main').getByRole('button', { name: '新しいスレッド' }).click();
  const text = page.getByRole('textbox', { name: '最初の発言' });
  await expect(text).toBeFocused();
  await text.fill('棚を片付ける');
  // What is written outlives a reload.
  await page.reload();
  await expect(text).toHaveValue('棚を片付ける');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await overflows(page)).toBe(false);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: '開始' }).click();
  await page.getByRole('alertdialog', { name: 'このフォルダーを信頼しますか' }).getByRole('button', { name: '信頼する' }).click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  await expect(page.getByRole('tab', { name: /棚を片付ける/ }).first()).toBeVisible();
  await expect(page.getByRole('tab', { name: '新しいスレッド' })).toHaveCount(0);
  await expect.poll(async () => (await threads()).map((t) => [t.title, t.projectId])).toEqual([['棚を片付ける', hub.projectId]]);

  await page.getByRole('complementary').getByRole('button', { name: '新しいスレッド' }).click();
  await expect(text).toBeFocused();
  await expect(text).toHaveValue('');
  await page.getByRole('combobox', { name: 'プロジェクト', exact: true }).selectOption('cross');
  await expect(page.getByRole('combobox', { name: '最初の会話を動かすプロジェクト' })).toHaveValue(String(hub.projectId));
  await text.fill('全体を見直す');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await overflows(page)).toBe(false);
  await page.setViewportSize({ width: 1280, height: 720 });
  await text.press('Control+Enter');
  await expect.poll(async () => (await threads()).find((t) => t.title === '全体を見直す')?.projectId).toBeNull();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
});

/** On the form, with the folder trusted already: these two do not depend on the test above. */
const prepare = async (page: Page) => {
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/`);
  await page.getByRole('complementary').getByRole('button', { name: '新しいスレッド' }).click();
};
const titled = async (title: string) => (await threads()).filter((thread) => thread.title === title).length;

test('a thread whose answer was lost is not made again after a reload', async ({ page }) => {
  test.setTimeout(120_000);
  await prepare(page);
  // The hub makes it, and the answer never arrives.
  let lose = true;
  await page.route('**/api/threads', async (route) => {
    if (route.request().method() !== 'POST' || !lose) return route.continue();
    const answer = await route.fetch();
    if (answer.status() !== 201) return route.fulfill({ response: answer });
    lose = false;
    return route.abort();
  });
  const text = page.getByRole('textbox', { name: '最初の発言' });
  await text.fill('一度だけ作る');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '作れたか分かりません' })).toBeVisible();
  const before = (await threads()).length;
  await page.reload();
  await expect(text).toHaveValue('一度だけ作る');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByRole('tab', { name: /一度だけ作る/ }).first()).toBeVisible();
  // The thread is named once its first message has arrived.
  await expect.poll(() => titled('一度だけ作る')).toBe(1);
  expect((await threads()).length).toBe(before);
});

test('the first message goes out while another tab is looked at, once', async ({ page }) => {
  test.setTimeout(120_000);
  await prepare(page);
  // Something to look at instead, then the form again.
  await page.getByRole('complementary').getByRole('button', { name: 'アクション' }).click();
  await page.getByRole('tab', { name: '新しいスレッド' }).click();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/threads', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const answer = await route.fetch();
    await held;
    return route.fulfill({ response: answer });
  });
  await page.getByRole('textbox', { name: '最初の発言' }).fill('背面で頼む');
  await page.getByRole('button', { name: '開始' }).click();
  await page.getByRole('tab', { name: 'アクション' }).click();
  release();
  // Sent without the conversation having been opened.
  await expect.poll(() => hub.given('背面で頼む'), { timeout: 30_000 }).toBe(1);
  const open = page.getByRole('status').getByRole('button', { name: '開く' });
  await open.press('Enter');
  const panel = page.locator('[id^="next-tabpanel-thread"]').filter({ visible: true });
  await expect(panel).toBeFocused();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  expect(hub.given('背面で頼む')).toBe(1);
});
