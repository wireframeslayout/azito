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
