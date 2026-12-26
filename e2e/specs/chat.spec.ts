// A chat from the screen, through a real hub and a runner, with a scripted `claude` (fixtures/chatHub.ts).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
test.describe.configure({ mode: 'serial' });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

async function open(page: Page): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}`);
}

const box = (page: Page) => page.getByRole('textbox', { name: 'プロンプトを入力…' });
async function say(page: Page, text: string): Promise<void> {
  await box(page).fill(text);
  await page.getByRole('button', { name: '送信（Ctrl/Cmd+Enter）' }).click();
}
const sessionId = async () => (await hub.harness.api<{ id: number }[]>(`/sessions?projectId=${hub.projectId}`))[0].id;
const reopen = async (page: Page) => page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}?chat=${await sessionId()}`);

test('starts a chat, answers what it asks, stops it, and goes on across a restart of the hub and the CLI', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page);
  await page.getByRole('button', { name: 'チャット', exact: true }).click();
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await page.getByRole('group', { name: '許可' }).getByText('確認する', { exact: true }).click();
  await page.getByRole('textbox', { name: '最初の発言' }).fill('こんにちは');
  await page.getByRole('button', { name: '開始' }).click();
  await page.getByRole('alertdialog', { name: 'このフォルダーを信頼しますか' }).getByRole('button', { name: '信頼する' }).click();
  await expect(page.getByText('done', { exact: true })).toHaveCount(1);

  // A question: one choice and several.
  await say(page, 'ask');
  await page.getByRole('radio', { name: /Blue/ }).check();
  await page.getByRole('checkbox', { name: /^A/ }).check();
  await page.getByRole('button', { name: '回答する' }).click();
  await expect(page.getByText('answered: allow')).toBeVisible();

  // A permission: once, then asked again and refused.
  await say(page, 'permit:ls');
  await page.getByRole('button', { name: '1 回だけ' }).click();
  await expect(page.getByText('answered: allow')).toHaveCount(2);
  await say(page, 'permit:ls');
  await page.getByRole('button', { name: '断る' }).click();
  await expect(page.getByText('answered: deny')).toBeVisible();

  // Stopped while it works.
  const never = path.join(hub.harness.rootDir, 'never');
  await say(page, `hold:${never}`);
  await page.getByRole('button', { name: '停止' }).click();
  await expect(page.getByRole('button', { name: '停止' })).toHaveCount(0);

  await hub.harness.restartHub();
  await reopen(page);
  await expect(page.getByText('answered: deny')).toBeVisible();
  await say(page, 'また');
  await expect(page.getByText('done', { exact: true })).toHaveCount(2);

  // To the CLI and back.
  await page.getByRole('button', { name: 'CLI で開く' }).click();
  await expect.poll(async () => (await hub.harness.tmux(['list-windows', '-a', '-F', '#{window_name}'])).stdout).toContain('g2-chat-');
  await reopen(page);
  await expect(page.getByText('CLI で使用中です。チャットは閲覧のみです。')).toBeVisible();
  await expect.poll(async () => {
    const windows = (await hub.harness.tmux(['list-windows', '-a', '-F', '#{session_name}:#{window_name}'])).stdout.split('\n');
    return (await hub.harness.tmux(['capture-pane', '-p', '-J', '-t', windows.find((name) => name.includes('g2-chat-'))!])).stdout;
  }).toContain('fake claude CLI');
  await page.getByRole('button', { name: 'チャットに戻る' }).click();
  // This `claude` has no hooks, so which conversation it is in is not known; and it still runs.
  await page.getByRole('button', { name: 'このチャットの会話' }).click();
  await page.getByRole('button', { name: '終了して戻る' }).click();
  await expect(box(page)).toBeEditable();
  await say(page, '戻った');
  await expect(page.getByText('done', { exact: true })).toHaveCount(3);
  // Each message was given to claude once.
  expect(hub.given('戻った')).toBe(1);
});

test('takes a message on a phone', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'ja-JP' });
  await open(page);
  await reopen(page);
  await say(page, 'スマホから');
  await expect(page.getByText('スマホから')).toBeVisible();
  await expect(page.getByText('done', { exact: true }).last()).toBeVisible();
  // Nothing is wider than the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.close();
});
