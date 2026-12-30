// Settings → Execution profiles: made, edited, saved after another screen changed it, deleted; and a phone where the list
// is read again while a finger is on a row.
import path from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';
import { Harness } from '../fixtures/harness';

const test = base.extend<object, { hub: Harness }>({
  hub: [async ({}, use) => {
    const hub = await Harness.start({ ownHome: true });
    await use(hub);
    await hub.stop();
  }, { scope: 'worker', timeout: 120_000 }],
});

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

interface Profile { name: string; label: string; rev: number; id: number }

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const profiles = (hub: Harness) => hub.api<Profile[]>('/execution-profiles');
const add = (hub: Harness, name: string) => hub.api('/execution-profiles', {
  method: 'POST', body: JSON.stringify({ name, label: name.toUpperCase(), harness: 'claude', permissionMode: 'default' }),
});

async function openSettings(page: Page, hub: Harness): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
  }, [hub.uiToken]);
  await page.goto(`${hub.baseUrl}/settings/execution-profiles`);
  await expect(page.getByRole('heading', { name: '実行設定' }).filter({ visible: true }).first()).toBeVisible();
}

test.afterEach(async ({ hub }) => {
  for (const profile of await profiles(hub)) await hub.api(`/execution-profiles/${profile.name}`, { method: 'DELETE' });
});

test('saved with nothing entered, each field says why', async ({ page, hub }) => {
  await openSettings(page, hub);
  await page.getByRole('button', { name: '追加', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(dialog.getByRole('textbox', { name: '名前', exact: true })).toHaveAccessibleDescription(/英小文字か数字で始め/);
  await expect(dialog.getByRole('textbox', { name: '表示名' })).toHaveAccessibleDescription(/1〜200 文字/);
  await expect(dialog.getByRole('textbox', { name: '名前', exact: true })).toBeFocused();
  await shot(page, 'execution-profile-empty-save');
});

test('made, edited, saved over a change made elsewhere, and deleted', async ({ page, hub }) => {
  await openSettings(page, hub);
  await page.getByRole('button', { name: 'はじめの設定を作る' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: '名前', exact: true })).toHaveValue('default');
  await shot(page, 'execution-profile-first');
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(page.getByRole('button', { name: '標準 を編集' })).toBeVisible();

  await page.getByRole('button', { name: '標準 を編集' }).click();
  await dialog.getByRole('textbox', { name: '表示名' }).fill('直した');
  await dialog.getByRole('button', { name: '保存' }).click();
  await expect(page.getByRole('button', { name: '直した を編集' })).toBeVisible();

  await page.getByRole('button', { name: '直した を編集' }).click();
  await dialog.getByRole('textbox', { name: '表示名' }).fill('こちらの名前');
  const [saved] = await profiles(hub);
  await hub.api('/execution-profiles/default', { method: 'PUT', body: JSON.stringify({ id: saved!.id, rev: saved!.rev, label: 'あちらの名前' }) });
  await dialog.getByRole('button', { name: '保存', exact: true }).click();
  await expect(dialog.getByRole('table')).toContainText('あちらの名前');
  expect((await profiles(hub))[0]!.label).toBe('あちらの名前');
  await expect(dialog.getByRole('table')).toBeInViewport();
  await shot(page, 'execution-profile-stale');
  await dialog.getByRole('button', { name: '自分の内容で保存' }).click();
  await expect(page.getByRole('button', { name: 'こちらの名前 を編集' })).toBeVisible();

  await page.getByRole('button', { name: 'こちらの名前 を削除' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '削除' }).click();
  await expect(page.getByText('実行設定がまだありません')).toBeVisible();
});

test('on a phone, a row pressed while the list is read again is the one that opens', async ({ browser, hub }) => {
  for (const name of ['b', 'c']) await add(hub, name);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await openSettings(page, hub);
  await expect(page.getByRole('button', { name: 'B を編集' })).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, 'execution-profiles-phone');

  // The list read after the delete waits until the finger is down.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/execution-profiles', async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole('button', { name: 'C を削除' }).tap();
  await page.getByRole('alertdialog').getByRole('button', { name: '削除' }).tap();
  await expect.poll(async () => (await profiles(hub)).map((p) => p.name)).toEqual(['b']);
  await add(hub, 'a');

  const row = page.getByRole('button', { name: 'B を編集' });
  const box = (await row.boundingBox())!;
  const finger = await context.newCDPSession(page);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  release();
  await expect(page.getByRole('button', { name: 'A を編集' })).toBeVisible();
  expect((await row.boundingBox())!.y).toBe(box.y);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: '名前', exact: true })).toHaveValue('b');
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, 'execution-profile-phone-edit');
  await context.close();
});

test('on a phone, "back" asks before unsaved input is lost, and takes the question back', async ({ browser, hub }) => {
  await add(hub, 'b');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', locale: 'ja-JP' });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  await openSettings(page, hub);
  await page.getByRole('button', { name: 'B を編集' }).tap();
  const dialog = page.getByRole('dialog');
  const label = dialog.getByRole('textbox', { name: '表示名' });
  await label.fill('まだ保存していない');
  const question = page.getByRole('alertdialog', { name: '入力を捨てますか？' });

  await page.goBack();
  await expect(question).toBeVisible();
  await page.goBack();
  await expect(question).toBeHidden();
  await expect(label).toHaveValue('まだ保存していない');

  await page.goBack();
  await question.getByRole('button', { name: '捨てる' }).tap();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'B を編集' })).toBeVisible();
  expect(page.url()).toContain('/settings/execution-profiles');
  await context.close();
});
