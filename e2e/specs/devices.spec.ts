// Registering a device with a code, what a `read` one is told, and cutting a device off — with a browser context per device.
import fs from 'node:fs';
import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { test, expect, type Harness } from '../fixtures/test';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

/** The screen of another device: nothing signed in, a phone's width. */
async function device(browser: Browser, url: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => { localStorage.setItem('azito-language', 'ja'); });
  await page.goto(url);
  return page;
}

/** A code from Settings → Devices, asked for on the screen that holds the UI token. */
async function showCode(admin: Page, harness: Harness, scope: '操作' | '閲覧のみ'): Promise<string> {
  await admin.goto(`${harness.baseUrl}/settings/devices`);
  await admin.getByRole('button', { name: '端末を追加' }).click();
  await admin.getByRole('group', { name: '範囲' }).getByRole('tab', { name: scope, exact: true }).click();
  await admin.getByRole('button', { name: 'コードを表示' }).click();
  const code = admin.locator('.pairing-code [aria-hidden="true"]');
  await expect(code).toBeVisible();
  return (await code.innerText()).trim();
}

async function claim(page: Page, code: string, name: string): Promise<void> {
  await page.getByRole('tab', { name: 'ペアリングコード' }).click();
  await page.getByLabel('コード', { exact: true }).fill(code);
  await page.getByLabel('端末の名前').fill(name);
  await page.getByRole('button', { name: '登録', exact: true }).click();
}

const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

test('registers a device with a code, lets it operate, cuts it off, and refuses the code a second time', async ({ app, browser, harness }) => {
  const code = await showCode(app, harness, '操作');
  const phone = await device(browser, harness.baseUrl);
  await noSideScroll(phone);
  await claim(phone, code, 'e2e の端末');
  await expect(app.getByText('端末を登録しました。')).toBeVisible();

  // It operates: what only an operator may do is done from it.
  await phone.goto(`${harness.baseUrl}/projects/new`);
  await phone.getByRole('textbox', { name: /名前|プロジェクト名/ }).first().fill('phone-made');
  await phone.getByRole('button', { name: '次へ' }).click();
  await expect(phone.getByText('2 / 3', { exact: false })).toBeVisible();
  await phone.getByRole('button', { name: '次へ' }).click();
  await phone.getByRole('button', { name: /作成/ }).click();
  await expect.poll(async () => (await harness.api<{ name: string }[]>('/projects')).map((p) => p.name)).toContain('phone-made');
  await noSideScroll(phone);

  await app.getByRole('button', { name: '閉じる' }).last().click();
  await app.getByRole('button', { name: 'e2e の端末 を取り消し' }).or(app.getByRole('button', { name: 'e2e の端末を取り消し' })).click();
  await app.getByRole('alertdialog').getByRole('button', { name: '取り消し', exact: true }).click();
  // Cut at once, without a reload: it is asked to sign in again.
  await expect(phone.getByRole('tab', { name: 'ペアリングコード' })).toBeVisible();

  const second = await device(browser, harness.baseUrl);
  await claim(second, code, 'もう一台');
  await expect(second.getByText('コードが違うか、期限が切れています。', { exact: false })).toBeVisible();
  await phone.context().close();
  await second.context().close();
});

test('changes a browser from the management client to a sub-client and back', async ({ browser, harness }) => {
  const page = await device(browser, harness.baseUrl);
  const uiToken = harness.uiToken;
  await page.getByPlaceholder('AZITO_UI_TOKEN').fill(uiToken);
  await page.getByRole('button', { name: '接続' }).click();
  await expect(page.getByPlaceholder('AZITO_UI_TOKEN')).toHaveCount(0);
  await page.goto(`${harness.baseUrl}/settings/devices`);
  await expect(page.getByText('管理クライアント', { exact: true })).toBeVisible();
  await noSideScroll(page);

  await page.getByRole('button', { name: 'サブクライアントに変更' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('戻すには', { exact: false })).toBeVisible();
  await dialog.getByLabel('名前').fill('切り替えた端末');
  await dialog.getByRole('button', { name: 'サブクライアントに変更' }).click();
  await expect(page.getByText('サブクライアント', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '端末を追加' })).toHaveCount(0);
  await noSideScroll(page);

  // A wrong token leaves the browser as the device it is.
  await page.getByRole('button', { name: '管理クライアントに変更' }).click();
  await dialog.getByLabel('UI トークン', { exact: true }).fill('wrong');
  await dialog.getByRole('button', { name: '管理クライアントに変更' }).click();
  await expect(dialog.getByText('UI トークンではありません。', { exact: false })).toBeVisible();
  await dialog.getByLabel('UI トークン', { exact: true }).fill(uiToken);
  await dialog.getByRole('button', { name: '管理クライアントに変更' }).click();
  await expect(page.getByRole('button', { name: '端末を追加' })).toBeVisible();
  await expect(page.getByText('切り替えた端末')).toBeVisible();
  await page.context().close();
});

test('tells a read-only device why a terminal and the files are not shown', async ({ app, browser, harness }) => {
  const dir = path.join(harness.rootDir, 'read-only-project');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'x');
  const project = await harness.createProject('read-only');
  await harness.api(`/projects/${project}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });
  const agent = await harness.startFakeAgent('e2e-read', 'agent', { supervised: false });
  const windowId = await harness.registerAgentWindow(project, agent.target);

  const reader = await device(browser, harness.baseUrl);
  await claim(reader, await showCode(app, harness, '閲覧のみ'), '読むだけ');
  await expect(reader.getByText('閲覧のみ — この端末からは変更できません。')).toBeVisible();
  await reader.setViewportSize({ width: 1280, height: 800 });

  await reader.goto(`${harness.baseUrl}/workspace/${project}?windowId=${windowId}&server=local`);
  // Said where the terminal would be (the spacing of wide characters is the terminal's own).
  await expect(reader.locator('.xterm-rows')).toHaveText(/閲\s*覧\s*の\s*み\s*の\s*端\s*末/);
  await reader.getByTitle('ファイル', { exact: true }).click();
  await expect(reader.getByText('閲覧のみの端末は、一覧・状態の確認と通知の受信だけができます。').first()).toBeVisible();
  await expect(reader.getByText('secret.txt')).toHaveCount(0);
  await reader.context().close();
});

const READ_ONLY = '閲覧のみの端末のため、この操作はできません。';

test('refuses the changes a read-only device can reach for, says why, and keeps what was typed', async ({ app, browser, harness }) => {
  const dir = path.join(harness.rootDir, 'refused-project');
  fs.mkdirSync(dir);
  const project = await harness.createProject('refused');
  await harness.api(`/projects/${project}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });
  const task = (await harness.api<{ id: number }>('/tasks', { method: 'POST', body: JSON.stringify({ title: 'a task', project_id: project }) })).id;
  const agent = await harness.startFakeAgent('e2e-refused', 'agent', { supervised: false });
  const windowId = await harness.registerAgentWindow(project, agent.target);

  const reader = await device(browser, harness.baseUrl);
  await claim(reader, await showCode(app, harness, '閲覧のみ'), '読むだけ 2');
  await expect(reader.getByText('閲覧のみ — この端末からは変更できません。')).toBeVisible();
  await reader.setViewportSize({ width: 1280, height: 800 });

  // The hub refuses each of them, whatever the screen does.
  const token = await reader.evaluate(() => (JSON.parse(localStorage.getItem('azito_ui_token') ?? sessionStorage.getItem('azito_ui_token')!) as { token: string }).token);
  for (const [method, route] of [
    ['POST', '/servers/local/mux/workspaces'], ['POST', '/servers'], ['POST', '/tasks'], ['PUT', `/tasks/${task}`], ['PUT', `/projects/${project}`],
    ['POST', `/windows/${windowId}/panes`], ['DELETE', `/windows/${windowId}/kill`], ['POST', `/units/1/execute`],
  ]) {
    const answer = await reader.request.fetch(`${harness.baseUrl}/api${route}`, { method, headers: { authorization: `Bearer ${token}` }, data: {} });
    expect({ route, status: answer.status(), error: (await answer.json()).error }).toEqual({ route, status: 403, error: 'operator_required' });
  }

  // Some screens say it inside their own "could not be saved".
  // The toast only: a terminal writes the same words in its own place.
  const toast = reader.locator('[role="status"] .raised-surface, [role="alert"] .raised-surface').filter({ hasText: READ_ONLY });
  /** The reason is shown for this press, and gone again before the next one. */
  const refused = async (press: () => Promise<void>) => {
    await expect(toast).toHaveCount(0);
    await press();
    await expect(toast.first()).toBeVisible();
  };
  const workspace = async (query = '') => {
    await reader.goto(`${harness.baseUrl}/workspace/${project}${query}`);
    await reader.getByTitle('オブジェクト', { exact: true }).click();
    await expect(toast).toHaveCount(0);
  };

  // A terminal: the reason is where it would be, not under a cover that waits for the agent.
  await reader.goto(`${harness.baseUrl}/workspace/${project}?windowId=${windowId}&server=local`);
  await expect(reader.locator('.xterm-rows')).toHaveText(/閲\s*覧\s*の\s*み/);
  await expect(reader.getByText(/を起動中/)).toHaveCount(0, { timeout: 5_000 });

  // Add a window: the dialog stays with what was typed, and does not say the window may have been made.
  await workspace();
  await reader.getByRole('button', { name: 'ウィンドウを追加' }).click();
  await reader.getByPlaceholder('例: dev').fill('my-window');
  await refused(() => reader.getByRole('button', { name: '作成して追加' }).click());
  await expect(reader.getByPlaceholder('例: dev')).toHaveValue('my-window');
  await expect(reader.getByRole('button', { name: '作成して追加' })).toBeEnabled();
  await expect(reader.getByText('ウィンドウの追加が完了していません')).toHaveCount(0);

  // Add a server, with the agent installed by the hub.
  await reader.goto(`${harness.baseUrl}/servers`);
  await reader.getByRole('button', { name: 'サーバーを追加' }).click();
  await reader.getByPlaceholder('例: dev-server').fill('my-server');
  await reader.getByPlaceholder(/user@hostname/).fill('me@host');
  await refused(() => reader.getByRole('button', { name: '追加', exact: true }).click());
  await expect(reader.getByPlaceholder('例: dev-server')).toHaveValue('my-server');
  await expect(reader.getByRole('button', { name: '追加', exact: true })).toBeEnabled();

  // Make a task.
  await workspace();
  await reader.getByTitle('タスク', { exact: true }).click();
  await reader.getByTitle('新規タスク').click();
  await reader.getByPlaceholder('実行する作業内容').fill('my task');
  await refused(() => reader.getByRole('button', { name: 'タスクを作成' }).click());
  await expect(reader.getByPlaceholder('実行する作業内容')).toHaveValue('my task');
  await expect(reader.getByRole('button', { name: 'タスクを作成' })).toBeEnabled();

  // Change a task's state.
  await reader.goto(`${harness.baseUrl}/workspace/${project}?task=${task}`);
  await reader.getByRole('button', { name: /オープン/ }).click();
  await refused(() => reader.getByText('完了', { exact: true }).click());
  await expect(reader.getByRole('button', { name: /オープン/ })).toBeEnabled();

  // Save the project's settings.
  await workspace();
  await reader.getByTitle('プロジェクト設定').click();
  const name = reader.getByRole('textbox').first();
  await name.fill('renamed');
  await refused(() => reader.getByRole('button', { name: '保存' }).click());
  await expect(name).toHaveValue('renamed');
  await expect(reader.getByRole('button', { name: '保存' })).toBeEnabled();

  // Split a pane of the window.
  await workspace(`?windowId=${windowId}&server=local`);
  await refused(() => reader.getByTitle('水平分割').click());

  // Open a shared browser.
  await workspace();
  await refused(() => reader.getByRole('button', { name: '新しく開く' }).first().click());

  // Nothing was changed by any of it.
  expect((await harness.api<{ name: string }>(`/projects/${project}`)).name).toBe('refused');
  expect((await harness.api<{ status: string }>(`/tasks/${task}`)).status).toBe('open');
  await reader.context().close();
});
