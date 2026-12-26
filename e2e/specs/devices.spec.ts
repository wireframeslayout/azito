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
  await expect(reader.locator('.xterm-rows')).toHaveText(/この\s*端\s*末\s*の\s*範\s*囲\s*で\s*は/);
  await reader.getByTitle('ファイル', { exact: true }).click();
  await expect(reader.getByText('閲覧のみの端末は、一覧・状態の確認と通知の受信だけができます。').first()).toBeVisible();
  await expect(reader.getByText('secret.txt')).toHaveCount(0);
  await reader.context().close();
});
