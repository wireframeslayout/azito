// "+" inside a thread of the new screen: another conversation beside the first one, by the keyboard, and on a phone.
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const rowOf = (page: Page, name: string) => page.getByRole('tablist', { name }).getByRole('tab');
const done = (page: Page) => page.getByText('done', { exact: true }).filter({ visible: true });
const plus = (page: Page) => page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true });
const conversations = (page: Page) => page.getByRole('tablist', { name: '会話' }).filter({ visible: true });
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

test('a side chat is started to the right, comes back after a reload, and fits a phone', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '相談', projectId: hub.projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill('ひとつめの発言');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(done(page)).toHaveCount(1);
  await expect(plus(page)).toHaveCount(1);

  // By the keyboard alone: down to "右", then back to the row.
  await plus(page).press('Enter');
  await expect(page.getByRole('menuitem', { name: 'サブチャット' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitemradio', { name: '右' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemradio', { name: '右' })).toHaveAttribute('aria-checked', 'true');
  await shot(page, 'menu-wide');
  await page.keyboard.press('Escape');
  await expect(plus(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemradio', { name: '現在のタブ' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');

  await expect(rowOf(page, '右のタブ')).toHaveText([/サブチャット/]);
  await expect(rowOf(page, '左のタブ')).toHaveText([/チャット/]);
  await expect(plus(page)).toHaveCount(2);
  const first = page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true });
  await first.fill('書きかけ');
  await page.reload();
  await expect(first).toHaveValue('書きかけ');
  await first.fill('ふたつめの発言');
  await shot(page, 'start-right');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(rowOf(page, '右のタブ')).toHaveText([/ふたつめの発言/]);
  await expect(done(page)).toHaveCount(2);

  await page.reload();
  await expect(rowOf(page, '右のタブ')).toHaveText([/ふたつめの発言/]);
  await expect(rowOf(page, '左のタブ')).toHaveText([/チャット/]);
  await expect(done(page)).toHaveCount(2);
  await shot(page, 'side-by-side');

  // On a phone: one row, "+" opens a sheet with no places, and two conversations keep their row.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 568 });
    await expect(plus(page)).toHaveCount(1);
    await page.getByRole('tab', { name: 'チャット', exact: true }).filter({ visible: true }).click();
    await expect(conversations(page)).toHaveCount(1);
    await expect.poll(() => noSideScroll(page)).toBe(true);
    await shot(page, `phone-${width}-two-conversations`);
    await plus(page).click();
    const sheet = page.getByRole('dialog', { name: 'タブを追加' });
    await expect(sheet.getByRole('button', { name: 'サブチャット' })).toBeVisible();
    await expect(sheet.getByRole('menuitemradio')).toHaveCount(0);
    // It slides up: the picture is of where it stops.
    await expect.poll(() => sheet.evaluate((element) => element.getAnimations().length)).toBe(0);
    await shot(page, `phone-${width}-sheet`);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  }

  // A thread with one conversation and a row of tabs has no row of conversations on a phone.
  const single = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '一本だけ', projectId: hub.projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${single.id}`);
  await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill('ひとつだけの発言');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(done(page)).toHaveCount(1);
  // Alone, it has no row of conversations; "+" is at the end of the row of the tabs inside.
  await expect(conversations(page)).toHaveCount(0);
  await expect(page.locator('.thread-view .next-tabbar').filter({ visible: true }).getByRole('button', { name: 'タブを追加' })).toBeVisible();
  await shot(page, 'phone-320-single-no-tabs');
  await plus(page).click();
  await page.getByRole('dialog', { name: 'タブを追加' }).getByRole('button', { name: 'サブチャット' }).click();
  await page.getByRole('tab', { name: 'チャット', exact: true }).filter({ visible: true }).click();
  await expect(conversations(page)).toHaveCount(0);
  await expect(plus(page)).toHaveCount(1);
  await expect.poll(() => noSideScroll(page)).toBe(true);
  await shot(page, 'phone-320-single-with-tabs');
});

/** On a new thread's page, with the folder trusted already. */
async function threadPage(page: Page, title: string, projectId: number | null): Promise<number> {
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title, projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  return id;
}
const firstText = (page: Page) => page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true });
const addSideChat = async (page: Page) => {
  await plus(page).first().click();
  await page.getByRole('menuitem', { name: 'サブチャット' }).click();
};

test('a start tab closed while the conversation is being made does not send it twice', async ({ page }) => {
  const id = await threadPage(page, '閉じて開く', hub.projectId);
  await firstText(page).fill('最初');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(done(page)).toHaveCount(1);

  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/threads/*/conversations', async (route) => {
    await held;
    await route.continue();
  });
  await addSideChat(page);
  await firstText(page).fill('一度だけ');
  await page.getByRole('button', { name: '開始' }).click();
  await page.getByRole('button', { name: 'サブチャット を閉じる' }).click();
  await addSideChat(page);
  await expect(page.getByText('送信中…').filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '開始' })).toHaveCount(0);
  release();
  await expect(firstText(page)).toHaveValue('');
  await expect.poll(() => hub.given('一度だけ')).toBe(1);
  const thread = await hub.harness.api<{ conversationList: unknown[] }>(`/threads/${id}`);
  expect(thread.conversationList).toHaveLength(2);
});

test('the project chosen for a side chat of a thread across projects comes back', async ({ page }) => {
  const other = await hub.harness.createProject('other');
  await threadPage(page, '横断の相談', null);
  const project = page.getByRole('combobox', { name: 'プロジェクト', exact: true }).filter({ visible: true });
  await project.selectOption(String(hub.projectId));
  await firstText(page).fill('横断の最初');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(done(page)).toHaveCount(1);

  await addSideChat(page);
  await expect(project).toHaveValue(String(hub.projectId));
  await project.selectOption(String(other));
  await page.getByRole('button', { name: 'サブチャット を閉じる' }).click();
  await addSideChat(page);
  await expect(project).toHaveValue(String(other));
  await page.reload();
  await expect(project).toHaveValue(String(other));
});
