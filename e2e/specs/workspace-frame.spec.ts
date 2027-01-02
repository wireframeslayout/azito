// The outer frame of the workspace, switched from the settings: what is kept across a round trip, what the new screen
// does with a request to open something, and that both buttons are there on a narrow screen.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
test.describe.configure({ mode: 'serial' });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

async function open(page: Page, url: string): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}${url}`);
}

const saved = (page: Page) => page.evaluate(() => ['workspace-tabs', 'workspace-tabs-active', 'workspace-layout', 'workspace-sidebar-width', 'workspace-active-project']
  .map((key) => localStorage.getItem(key)));
const screenButton = (page: Page, name: string) => page.getByRole('group', { name: '画面' }).getByRole('button', { name });
const sidebar = (page: Page) => page.getByRole('complementary', { name: 'サイドバー' });
const newScreen = (page: Page) => sidebar(page).getByText('新しい画面（作成中）', { exact: true });
const returnButton = (page: Page) => page.getByRole('button', { name: 'いまの画面に戻す' });
// The current screen's words, and the new screen's.
const composer = (page: Page) => page.getByRole('combobox', { name: /^(プロンプト|メッセージ)を入力…$/ });
/** The tabs of the new screen (a thread's tab has a row of tabs of its own). */
const screenTabs = (page: Page) => page.getByRole('tablist', { name: '開いているタブ' }).getByRole('tab');

async function toNewScreen(page: Page): Promise<void> {
  await page.goto(`${hub.harness.baseUrl}/settings/appearance`);
  await screenButton(page, '新しい画面（作成中）').click();
  await expect(screenButton(page, '新しい画面（作成中）')).toHaveAttribute('aria-pressed', 'true');
}

test('keeps the tabs and a half-written message across the new screen and a reload, and opens a chat from there', async ({ page }) => {
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await open(page, `/workspace/${hub.projectId}`);
  await page.getByRole('button', { name: 'チャット', exact: true }).click();
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await page.getByRole('textbox', { name: '最初の発言' }).fill('こんにちは');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByText('done', { exact: true })).toHaveCount(1);
  await composer(page).fill('書きかけの発言');
  const before = await saved(page);

  await toNewScreen(page);
  await page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}`);
  await page.reload();
  await expect(newScreen(page)).toBeVisible();
  await returnButton(page).click();

  await expect(composer(page)).toHaveValue('書きかけの発言');
  // The project it was opened with by URL is saved as the screen is left; the rest is as it was.
  expect(await saved(page)).toEqual([...before.slice(0, -1), String(hub.projectId)]);
  expect(hub.given('こんにちは')).toBe(1);
  expect(hub.given('書きかけの発言')).toBe(0);

  // In the new screen the same conversation opens in a tab, with the same half-written message.
  await toNewScreen(page);
  const [{ id }] = await hub.harness.api<{ id: number }[]>(`/sessions?projectId=${hub.projectId}`);
  await page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}?chat=${id}`);
  await expect(screenTabs(page)).toHaveCount(1);
  await expect(composer(page)).toHaveValue('書きかけの発言');
  await expect(page).toHaveURL(new RegExp(`/workspace/${hub.projectId}$`));
});

test('opens a chat found by search in a tab, which a reload brings back beside one it cannot read', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  await open(page, `/workspace/${hub.projectId}`);
  await expect(newScreen(page)).toBeVisible();
  const [{ number }] = await hub.harness.api<{ number: number }[]>(`/sessions?projectId=${hub.projectId}`);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Shift');
  await page.keyboard.press('Shift');
  const search = page.getByRole('combobox', { name: '検索' });
  await search.fill(`W-${number}`);
  await expect(page.getByRole('option', { name: new RegExp(`W-${number}`) })).toBeVisible();
  await search.press('Enter');
  await expect(screenTabs(page)).toHaveCount(1);
  await composer(page).fill('新しい画面の書きかけ');

  await page.reload();
  await expect(screenTabs(page).and(page.locator('[aria-selected="true"]'))).toHaveCount(1);
  await expect(composer(page)).toHaveValue('新しい画面の書きかけ');

  const newer = { id: 'board:1', kind: 'board', title: '新しい種類', openerId: null, data: { boardId: 1 } };
  await page.evaluate((entry) => {
    const value = JSON.parse(localStorage.getItem('azito.frame.next.tabs')!);
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ ...value, tabs: [...value.tabs, entry], activeId: entry.id }));
  }, newer);
  // As a browser tab opened anew: an entry of the history that names a tab would keep that one selected.
  await page.evaluate(() => history.replaceState({ ...history.state, usr: null }, ''));
  await page.reload();
  await expect(page.getByText('このタブは、この版では開けません')).toBeVisible();
  // Only the selected tab is loaded.
  await expect(composer(page)).toHaveCount(0);

  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  // A phone has no row of the screen's tabs; what was opened is in one again on a wider screen.
  await expect(screenTabs(page)).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await screenTabs(page).and(page.locator('[aria-selected="true"]')).focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(composer(page)).toHaveValue('新しい画面の書きかけ');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('azito.frame.next.tabs')!).tabs.at(-1))).toEqual(newer);
  await page.keyboard.press('Delete');
  await expect(screenTabs(page)).toHaveCount(1);
});

test('opens ?thread= in a tab, and a reload brings back its conversation with what was written', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  const [{ id, taskId }] = await hub.harness.api<{ id: number; taskId: number }[]>(`/sessions?projectId=${hub.projectId}`);
  await open(page, `/?thread=${taskId}&chat=${id}`);
  await expect(screenTabs(page)).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 2, name: new RegExp(`^#${taskId}`) })).toBeVisible();
  await expect(page).toHaveURL(`${hub.harness.baseUrl}/`);
  await composer(page).fill('スレッドの書きかけ');

  await page.reload();
  await expect(composer(page)).toHaveValue('スレッドの書きかけ');
  // One conversation has no row of tabs.
  await expect(page.getByRole('tablist', { name: '会話' })).toHaveCount(0);

  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('comes back to the same terminal, which takes input again', async ({ page }) => {
  const agent = await hub.harness.startFakeAgent('frame-terminal', 'agent', { supervised: false, recordInput: true });
  const windowId = await hub.harness.registerAgentWindow(hub.projectId, agent.target, { label: 'frame-terminal' });
  await open(page, `/workspace/${hub.projectId}?windowId=${windowId}&server=local`);
  const terminal = page.locator('.xterm').filter({ visible: true }).first();
  await terminal.click();
  await page.keyboard.type('before');
  await expect.poll(() => agent.readInput()).toContain('before');

  await toNewScreen(page);
  await page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}`);
  await expect(page.locator('.xterm')).toHaveCount(0);
  await returnButton(page).click();

  await terminal.click();
  await page.keyboard.type('after');
  await expect.poll(() => agent.readInput()).toContain('after');
  await hub.harness.deleteWindow(windowId);
  await agent.kill();
});

test('keeps the sidebar over the global pages, and folded across a reload', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  await open(page, '/settings/appearance');
  const settings = sidebar(page).getByRole('button', { name: '設定', exact: true });
  await expect(settings).toHaveAttribute('aria-current', 'page');
  const environments = sidebar(page).getByRole('button', { name: '環境', exact: true });
  await environments.click();
  await expect(page).toHaveURL(/\/servers$/);
  await expect(environments).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(settings).toHaveAttribute('aria-current', 'page');

  // Nothing to take hold of, a scrollbar first, is drawn under the width handle.
  const handle = sidebar(page).getByRole('separator', { name: 'サイドバーの幅を変更' });
  const body = (await page.locator('.next-sidebar-body').boundingBox())!;
  expect(body.x + body.width).toBeLessThanOrEqual((await handle.boundingBox())!.x);

  await sidebar(page).getByRole('button', { name: 'サイドバーを折りたたむ' }).click();
  await page.reload();
  await sidebar(page).getByRole('button', { name: 'サイドバーを展開' }).click();
  await expect(environments).toBeVisible();

  await handle.focus();
  await page.keyboard.press('ArrowRight');
  await page.reload();
  await expect(handle).toHaveAttribute('aria-valuenow', '336');
});

test('has five places at the bottom at 320px, and switches with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, '/settings/appearance');
  await screenButton(page, '新しい画面（作成中）').focus();
  await page.keyboard.press('Enter');
  await page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}`);

  const bottom = page.getByRole('navigation', { name: '下のメニュー' });
  await expect(bottom.getByRole('button')).toHaveCount(5);
  for (const place of await bottom.getByRole('button').all()) await expect(place).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await bottom.getByRole('button', { name: 'プロジェクト' }).click();
  await expect(page).toHaveURL(/\/projects$/);

  const menu = bottom.getByRole('button', { name: 'メニュー' });
  await menu.focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'メニュー' });
  await sheet.getByRole('button', { name: 'いまの画面に戻す' }).focus();
  await page.keyboard.press('Enter');
  await expect(bottom).toHaveCount(0);
});

test('names an unsaved file before switching, and keeps the edit when cancelled', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  fs.writeFileSync(path.join(hub.projectDir, 'notes.txt'), '最初の行\n');
  await open(page, `/workspace/${hub.projectId}`);
  await page.getByRole('navigation', { name: 'ローカルメニュー' }).getByRole('button', { name: 'ファイル', exact: true }).click();
  await page.getByText('notes.txt', { exact: true }).click();
  const editor = page.locator('.cm-content').filter({ visible: true });
  await editor.click();
  await page.keyboard.type('書きかけ');

  // Within the app: a reload would drop the edit before the switch is asked about.
  await page.evaluate(() => {
    history.pushState({}, '', '/settings/appearance');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await screenButton(page, '新しい画面（作成中）').click();
  const dialog = page.getByRole('alertdialog', { name: '画面を切り替えますか？' });
  await expect(dialog).toContainText('notes.txt');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await expect(screenButton(page, 'いまの画面')).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(editor).toContainText('書きかけ');
});

test('offers a reload when the file of the current screen is gone, as after an update of the hub', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'next'));
  await open(page, `/workspace/${hub.projectId}`);
  await expect(newScreen(page)).toBeVisible();

  // The built file: its name carries a hash of its content.
  const gone = '**/assets/Workspace-*.js';
  let refused = 0;
  await page.route(gone, (route) => { refused++; return route.fulfill({ status: 404 }); });
  // The seed above runs on every load and would bring the new screen back after the reload.
  await page.addInitScript(() => localStorage.setItem('azito.workspaceFrame', 'current'));
  await returnButton(page).click();
  await expect(page.getByRole('alert').filter({ hasText: '画面を読み込めません' })).toBeVisible();
  expect(refused).toBeGreaterThan(0);

  await page.unroute(gone);
  await page.getByRole('button', { name: '再読み込み' }).click();
  await expect(page.getByRole('navigation', { name: 'ローカルメニュー' })).toBeVisible();
});

test('puts the focus on the selected tab after a confirmed close, and on the empty screen after the last one', async ({ page }) => {
  for (const name of ['first.txt', 'second.txt']) fs.writeFileSync(path.join(hub.projectDir, name), `${name}\n`);
  const tabs = ['first.txt', 'second.txt'].map((name) => {
    const file = path.join(hub.projectDir, name);
    return { id: `file:local:${file}`, kind: 'file', title: name, openerId: null, data: { serverName: 'local', path: file, projectId: hub.projectId } };
  });
  await page.addInitScript((value) => {
    localStorage.setItem('azito.workspaceFrame', 'next');
    localStorage.setItem('azito.frame.next.tabs', value);
  }, JSON.stringify({ v: 1, tabs, activeId: tabs[0].id }));
  await open(page, `/workspace/${hub.projectId}`);
  const editor = page.locator('.cm-content').filter({ visible: true });
  await editor.click();
  await page.keyboard.type('書きかけ');

  await page.getByRole('tab', { name: /first\.txt/ }).focus();
  await page.keyboard.press('Delete');
  const discard = page.getByRole('alertdialog').getByRole('button', { name: '破棄して閉じる' });
  await discard.focus();
  await page.keyboard.press('Enter');
  const second = page.getByRole('tab', { name: 'second.txt' });
  await expect(second).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(second).toBeFocused();
  await expect(second).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('Delete');
  await expect(page.locator('.next-frame-empty')).toBeFocused();
});
