// What a headless conversation is doing, outside its own screen: the tab, the active windows list, the objects list, on a
// wide screen and on a phone. A real hub and runner with a scripted `claude` (fixtures/chatHub.ts).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
test.describe.configure({ mode: 'serial' });

/** Where the pictures of the screens go, when asked for. */
const SHOTS = process.env.CHAT_SHOTS;

let hub: ChatHub;
let session = 0;
let release = 0;
test.beforeAll(async () => {
  hub = await startChatHub();
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  session = (await hub.harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', permissionMode: 'default' }) })).id;
});
test.afterAll(async () => { await hub.stop(); });

const say = (text: string) => hub.harness.api(`/sessions/${session}/turns`, { method: 'POST', body: JSON.stringify({ id: randomUUID(), text }) });
/** A message that keeps the agent at work until the returned function is called. */
async function hold(): Promise<() => void> {
  const file = path.join(hub.harness.rootDir, `release-${release += 1}`);
  await say(`hold:${file}`);
  return () => fs.writeFileSync(file, '');
}

async function open(browser: Browser, url: string, phone = false): Promise<Page> {
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, locale: 'ja-JP', hasTouch: phone });
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('active-windows-collapsed', '0');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}${url}`);
  return page;
}
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `status-${name}.png`) }); };

const objects = async (page: Page) => page.getByRole('navigation', { name: 'ローカルメニュー' }).getByRole('button', { name: 'オブジェクト', exact: true }).click();
/** The rows of the active windows list, by the header above them. */
const activeList = (page: Page) => page.getByRole('button', { name: /^アクティブウィンドウ \(\d+\)/ }).locator('xpath=..');

test('at work, waiting for permission and finished: the tab, the active list and the objects list say so', async ({ browser }) => {
  const title = () => hub.harness.api<{ title: string | null }[]>(`/sessions?projectId=${hub.projectId}`).then((list) => list[0].title ?? `#${session}`);
  const done = await hold();
  const name = await title();
  // Opened from a push notification's address: the chat tab is there, and then left for the objects list.
  const page = await open(browser, `/workspace/${hub.projectId}?chat=${session}`);
  await objects(page);
  const row = page.getByRole('button', { name: new RegExp(`^${name.slice(0, 8)}`) }).filter({ visible: true });
  await expect(page.getByRole('button', { name: /^チャット 1$/ })).toBeVisible();
  await expect(activeList(page)).toContainText(name.slice(0, 8));
  await expect(page.getByRole('button', { name: 'アクティブウィンドウ (1)' })).toBeVisible();
  await expect(page.locator('.row-hover', { hasText: '応答中' }).first()).toBeVisible();

  // On another screen: the tab, not the one in front, carries the mark.
  // Another tab in front of it: a pinned tab is not replaced by the next one.
  await page.locator('xpath=//span[contains(@class, "icon-btn")]/preceding-sibling::span[contains(., "hold:")]').first().click({ button: 'right' });
  await page.getByText('タブをピン留め', { exact: true }).click();
  await page.getByRole('button', { name: 'チャット', exact: true }).click();
  await expect(page.locator('.tab-active-comet')).toContainText(name.slice(0, 8));
  await shot(page, 'pc-running');
  done();
  await expect(activeList(page)).toContainText('完了');
  await objects(page);
  await shot(page, 'pc-finished');

  await say('permit:ls');
  await expect(activeList(page)).toContainText('回答待ち');
  await expect(row.filter({ hasText: '回答待ち' }).first()).toBeVisible();
  await shot(page, 'pc-waiting');

  // A row opens the conversation, where the question is answered.
  await activeList(page).getByRole('button', { name: new RegExp(name.slice(0, 8)) }).first().click();
  await page.getByRole('button', { name: '1 回だけ' }).click();
  await expect(page.getByText('answered: allow')).toBeVisible();
  await page.close();
});

test('from another project, a row opens the conversation; an answer that was not seen is counted until it is', async ({ browser }) => {
  const other = await hub.harness.createProject('other');
  const page = await open(browser, `/workspace/${other}`);
  const done = await hold();
  await expect(page.getByRole('button', { name: 'アクティブウィンドウ (1)' })).toBeVisible();
  done();
  await expect(activeList(page)).toContainText('完了');
  await expect(page.getByRole('button', { name: 'アクティブウィンドウ (1)' })).toBeVisible();
  await activeList(page).getByRole('button', { name: /こんにちは|hold:/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`/workspace/${hub.projectId}`));
  await expect(page.getByRole('region', { name: '会話ログ' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'アクティブウィンドウ (0)' })).toBeVisible();
  await page.close();
});

test('on a phone: the bar at the bottom and the tab chip', async ({ browser }) => {
  const page = await open(browser, `/workspace/${hub.projectId}?chat=${session}`, true);
  await say('permit:pwd');
  await expect(page.getByRole('button', { name: '1 回だけ' })).toBeVisible();
  // Another tab in front, so that the conversation is not being looked at.
  const other = await open(browser, `/workspace/${hub.projectId}`, true);
  await other.getByRole('button', { name: '稼働ステータス' }).click();
  await expect(other.getByRole('dialog', { name: '稼働ステータス' })).toContainText('回答待ち');
  await shot(other, 'mobile-waiting');
  await other.getByRole('dialog', { name: '稼働ステータス' }).getByRole('button', { name: /回答待ち/ }).click();
  await other.getByRole('button', { name: '1 回だけ' }).click();
  await expect(other.getByRole('button', { name: '1 回だけ' })).toHaveCount(0);

  await other.close();
  await page.close();

  // A phone that does not have the conversation's tab in front: what finishes there is not taken as seen.
  const away = await open(browser, `/workspace/${hub.projectId}`, true);
  const done = await hold();
  await away.getByRole('button', { name: '稼働ステータス' }).click();
  const sheet = away.getByRole('dialog', { name: '稼働ステータス' });
  await expect(sheet).toContainText('稼働中 1');
  await shot(away, 'mobile-running');
  done();
  await expect(sheet).toContainText('完了');
  await shot(away, 'mobile-finished');
  expect(await away.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await away.close();
});

test('open in the CLI: the window stands for the conversation, with one row', async ({ browser }) => {
  const page = await open(browser, `/workspace/${hub.projectId}`);
  await objects(page);
  await expect(page.getByRole('button', { name: /^チャット 1$/ })).toBeVisible();
  await hub.harness.api(`/sessions/${session}/terminal`, { method: 'POST' });
  // The window is in the list now; the conversation is not listed a second time.
  await expect(page.getByRole('button', { name: /^チャット \d+$/ })).toHaveCount(0);
  await expect(page.getByText(/^W-\d+$/)).toHaveCount(1);
  // Nor a second time in the active list: what is there for it is the window.
  await expect(activeList(page).locator(".row-hover")).toHaveCount(1);
  await shot(page, 'pc-cli');
  await page.close();
});
