// A chat from the screen, through a real hub and a runner, with a scripted `claude` (fixtures/chatHub.ts).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
test.describe.configure({ mode: 'serial' });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

async function open(page: Page, chatId?: number): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}${chatId === undefined ? '' : `?chat=${chatId}`}`);
}

const box = (page: Page) => page.getByRole('combobox', { name: 'プロンプトを入力…' });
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
  // The focus follows: to where one writes, and back to the button after a cancel.
  await expect(page.getByRole('textbox', { name: '最初の発言' })).toBeFocused();
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.getByRole('button', { name: '新しいチャット' })).toBeFocused();
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await page.getByRole('combobox', { name: '許可' }).selectOption({ label: '確認する' });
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
  // Back from the CLI window's own chat: its input takes nothing while the hub has not answered.
  await page.getByRole('button', { name: 'CLI を開く' }).click();
  await page.getByRole('tab', { name: 'チャット' }).filter({ visible: true }).click();
  const inWindow = box(page).filter({ visible: true });
  await inWindow.fill('CLI で書いた文');
  let answer = (): void => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route('**/api/sessions/*/chat', async (route) => { await held; await route.continue(); }, { times: 1 });
  await page.getByRole('button', { name: 'チャットに戻る' }).filter({ visible: true }).click();
  await expect(inWindow).toBeDisabled();
  await expect(page.getByRole('note').filter({ hasText: '会話を引き継いでいます' })).toBeVisible();
  await expect(page.getByRole('button', { name: '送信（Ctrl/Cmd+Enter）' }).filter({ visible: true })).toBeDisabled();
  answer();
  // This `claude` has no hooks, so which conversation it is in is not known; and it still runs.
  await page.getByRole('button', { name: 'このチャットの会話' }).click();
  await page.getByRole('button', { name: '終了して戻る' }).click();
  await expect(box(page).filter({ visible: true })).toHaveValue('CLI で書いた文');
  await say(page, '戻った');
  await expect(page.getByText('done', { exact: true })).toHaveCount(3);
  // Each message was given to claude once.
  expect(hub.given('戻った')).toBe(1);
});

test('replaces the first line of the first message with the title Claude makes, in the header and in the list', async ({ page, browser }) => {
  test.setTimeout(90_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await open(page);
  await page.getByRole('button', { name: 'チャット', exact: true }).click();
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await page.getByRole('textbox', { name: '最初の発言' }).fill('最初の行です title-newline');
  await page.getByRole('button', { name: '開始' }).click();
  const header = page.locator('.chat-title');
  await expect(header).toContainText('一行目', { timeout: 30_000 });
  await expect(header).not.toContainText('最初の行です');

  const lister = await browser.newPage();
  await open(lister);
  await lister.getByRole('button', { name: 'チャット', exact: true }).click();
  await expect(lister.locator('.list-row').filter({ hasText: '一行目' })).toBeVisible({ timeout: 30_000 });
  await expect(lister.locator('.list-row').filter({ hasText: '最初の行です' })).toHaveCount(0);
  await lister.close();
});

test('shows what was sent at once, also while Claude Code is slow to start, once, and gives back what was refused', async ({ page }) => {
  test.setTimeout(90_000);
  hub.slowStart(6000);
  await open(page);
  await page.getByRole('button', { name: 'チャット', exact: true }).click();
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await page.getByRole('textbox', { name: '最初の発言' }).fill('最初の発言です');
  const log = page.getByRole('region', { name: '会話ログ' });
  let started = Date.now();
  await page.getByRole('button', { name: '開始' }).click();
  await expect(log.getByText('最初の発言です', { exact: true })).toBeVisible({ timeout: 30_000 });
  console.log(`first message visible after ${Date.now() - started} ms`);
  await expect(log.getByText('このセッションにはまだメッセージがありません')).toHaveCount(0);
  // The record has it now as well: still one.
  await expect(log.getByText('done', { exact: true })).toHaveCount(1, { timeout: 30_000 });
  await expect(log.getByText('最初の発言です', { exact: true })).toHaveCount(1);

  // A follow-up: on screen before the hub has answered, the input free, and one of it afterwards.
  const turns = /\/api\/sessions\/\d+\/turns$/;
  await page.route(turns, async (route) => { await new Promise((resolve) => setTimeout(resolve, 3000)); await route.continue(); });
  started = Date.now();
  await say(page, '続きの発言です');
  await expect(log.getByText('続きの発言です', { exact: true })).toBeVisible({ timeout: 30_000 });
  console.log(`follow-up visible after ${Date.now() - started} ms`);
  await expect(log.getByText('送信中')).toBeVisible();
  await expect(box(page)).toBeEditable();
  await expect(box(page)).toHaveValue('');
  await expect(log.getByText('done', { exact: true })).toHaveCount(2, { timeout: 30_000 });
  await expect(log.getByText('続きの発言です', { exact: true })).toHaveCount(1);
  await expect(log.getByText('送信中')).toHaveCount(0);
  await page.unroute(turns);

  // Refused: it comes back into the input, in front of what was written since.
  await page.route(turns, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'no', code: 'needs_resolution' }) });
  });
  await say(page, '断られる発言');
  await box(page).fill('次の下書き');
  await expect(box(page)).toHaveValue('断られる発言\n\n次の下書き');
  await expect(log.getByText('断られる発言', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('alert').filter({ hasText: '途切れた発言' })).toBeVisible();
  hub.slowStart(0);

  // Half written, and the page loaded again before the debounce: still there.
  await box(page).fill('書きかけの文');
  await reopen(page);
  await expect(box(page)).toHaveValue('書きかけの文');
  await page.unroute(turns);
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
  // Nor at the narrowest width: nothing sticks out to the side.
  await page.setViewportSize({ width: 320, height: 640 });
  const beyond = () => page.evaluate(() => [...document.querySelectorAll('.chat-session > *, .thread-composer *, .chat-status *')]
    .filter((element) => !element.classList.contains('sr-only') && element.getBoundingClientRect().right > 320.5).length);
  await expect.poll(beyond).toBe(0);
  // Where it runs, in full, also where the line has no room for it.
  await expect(page.locator('.chat-status')).toContainText(`${hub.projectDir}（サーバー: local）`);
  await page.locator('.chat-status-button').click();
  const settings = page.getByRole('dialog');
  await expect(settings.getByRole('textbox', { name: 'サーバー' })).toHaveValue('local');
  await expect(settings.getByRole('textbox', { name: 'フォルダー' })).toHaveValue(hub.projectDir);
  await page.keyboard.press('Escape');
  await page.close();
});

test('has one tab send at a time, and another takes over under the same ID when that one is closed', async ({ page, context }) => {
  test.setTimeout(90_000);
  const turns = /\/api\/sessions\/\d+\/turns$/;
  await open(page);
  await reopen(page);
  // The first tab's sending never reaches the hub.
  const first: string[] = [];
  await page.route(turns, (route) => { first.push(route.request().postDataJSON().id); });
  await say(page, '引き継ぐ発言');
  await expect.poll(() => first.length).toBe(1);

  const other = await context.newPage();
  const second: string[] = [];
  other.on('request', (request) => { if (request.method() === 'POST' && turns.test(request.url())) second.push(request.postDataJSON().id); });
  await open(other);
  await reopen(other);
  const log = other.getByRole('region', { name: '会話ログ' });
  await expect(log.getByText('引き継ぐ発言', { exact: true })).toBeVisible({ timeout: 30_000 });
  // It waits for its turn.
  await other.waitForTimeout(1500);
  expect(second).toEqual([]);

  await page.close();
  await expect.poll(() => second.length, { timeout: 30_000 }).toBe(1);
  expect(second).toEqual(first);
  await expect(log.getByText('送信中')).toHaveCount(0, { timeout: 30_000 });
  await expect(log.getByText('引き継ぐ発言', { exact: true })).toHaveCount(1);
  await expect(box(other)).toHaveValue('');
});

test('forks a chat from a finished reply: the fork takes over up to there, and both lead to each other', async ({ page }) => {
  test.setTimeout(90_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  const source = await hub.harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  await open(page, source.id);
  const log = page.getByRole('region', { name: '会話ログ' });
  await say(page, '分かれる前の発言');
  await expect(log.getByText('done', { exact: true })).toHaveCount(1);
  await say(page, '分かれたあとの発言');
  await expect(log.getByText('done', { exact: true })).toHaveCount(2);

  await log.getByRole('button', { name: 'ここからフォーク' }).first().click();
  const dialog = page.getByRole('dialog', { name: '会話をフォーク' });
  await expect(dialog.getByText('ファイルは共有します', { exact: false })).toBeVisible();
  await dialog.getByRole('textbox', { name: '名前' }).fill('別の案');
  await dialog.getByRole('button', { name: 'フォーク', exact: true }).click();

  // The new chat: what was taken over is folded, and ends at the reply it was forked from.
  const fork = page.locator('.chat-session:visible');
  await expect(fork.getByRole('button', { name: '引き継いだ会話を表示' })).toBeVisible();
  await fork.getByRole('button', { name: '引き継いだ会話を表示' }).click();
  await expect(fork.getByText('分かれる前の発言', { exact: true })).toBeVisible();
  await expect(fork.getByText('分かれたあとの発言', { exact: true })).toHaveCount(0);
  await say(page, '分かれた先の発言');
  await expect(fork.getByText('分かれた先の発言', { exact: true })).toBeVisible();
  await expect(fork.getByText('done', { exact: true })).toHaveCount(2);

  // The same after a reload, and back to the source, which lists the fork under the reply.
  await page.reload();
  const again = page.locator('.chat-session:visible');
  await expect(again.getByRole('button', { name: '引き継いだ会話を表示' })).toBeVisible();
  await again.getByRole('button', { name: '元の会話へ' }).click();
  await expect(page.locator('.chat-session:visible').getByRole('button', { name: 'ここから分かれた会話 1' })).toBeVisible();
});

test('shows a message from another conversation as a notice row, not as a bubble of the user', async ({ page }) => {
  test.setTimeout(90_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  type Chat = { id: number; number: number; harnessSessionId: string };
  const sender = await hub.harness.api<Chat>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  const receiver = await hub.harness.api<Chat>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  const sendTurn = (id: number, text: string) => hub.harness.api(`/sessions/${id}/turns`, { method: 'POST', body: JSON.stringify({ id: randomUUID(), text }) });
  await sendTurn(sender.id, '送り主のチャット');
  await sendTurn(receiver.id, '受け取り手のチャット');
  await expect.poll(() => hub.given('送り主のチャット')).toBe(1);
  await expect.poll(() => hub.given('受け取り手のチャット')).toBe(1);
  await hub.enableMessaging(sender.number);
  await hub.enableMessaging(receiver.number);
  const sent = await hub.mcpTool(sender.harnessSessionId, 'message_send', { to: `W-${receiver.number}`, text: '連絡の本文です' });
  expect(sent.isError).toBeUndefined();
  await expect.poll(async () => {
    const detail = await hub.harness.api<{ turns: Array<{ kind: string }> }>(`/sessions/${receiver.id}`);
    return detail.turns.some((turn) => turn.kind === 'notice');
  }, { timeout: 30_000 }).toBe(true);
  // Let the notice turn end so that the record has it.
  await expect.poll(async () => {
    const detail = await hub.harness.api<{ session: { activity: string }; turns: Array<{ kind: string; state: string }> }>(`/sessions/${receiver.id}`);
    const notice = detail.turns.find((turn) => turn.kind === 'notice');
    return notice !== undefined && notice.state === 'completed' && detail.session.activity === 'idle';
  }, { timeout: 30_000 }).toBe(true);

  await open(page, receiver.id);
  const log = page.getByRole('region', { name: '会話ログ' });
  const notice = log.locator('.message-row').filter({ hasText: 'からの連絡' });
  await expect(notice).toHaveCount(1);
  await expect(notice).toHaveAttribute('open', '');
  await expect(notice).toContainText('連絡の本文です');
  await expect(log).not.toContainText('利用者の発言ではありません');
  await expect(log.locator('.thread-bubble').filter({ hasText: '連絡の本文です' })).toHaveCount(0);
});

test('shows an attached picture in the conversation, without its path, and enlarges it', async ({ page }) => {
  const chat = await hub.harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  await open(page, chat.id);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.locator('input[type="file"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  const attached = page.getByRole('list', { name: '添付' });
  await expect(attached.getByRole('img', { name: 'shot.png' })).toBeVisible();
  await expect(box(page)).toHaveValue('');
  // Kept across a reload, and read back from the hub.
  await page.reload();
  await expect(attached.getByRole('img', { name: 'shot.png' })).toBeVisible();
  await say(page, 'を見て');
  await expect(attached).toHaveCount(0);

  const log = page.getByRole('region', { name: '会話ログ' });
  await expect(log.getByRole('img', { name: 'shot.png' })).toBeVisible();
  await expect(log.locator('.thread-bubble').filter({ hasText: 'を見て' }).first()).toBeVisible();
  await expect(log.locator('.thread-bubble').filter({ hasText: 'attachments' })).toHaveCount(0);

  await page.reload();
  await log.getByRole('button', { name: 'shot.png を拡大' }).click();
  const dialog = page.getByRole('dialog', { name: 'shot.png' });
  await expect(dialog.getByRole('img', { name: 'shot.png' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '保存' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('keeps an enlarged image open when a pending message enters the record after reload', async ({ page }) => {
  test.setTimeout(120_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  const chat = await hub.harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  await open(page, chat.id);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.locator('input[type="file"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('list', { name: '添付' }).getByRole('img', { name: 'shot.png' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('list', { name: '添付' }).getByRole('img', { name: 'shot.png' })).toBeVisible();
  const log = page.getByRole('region', { name: '会話ログ' });
  await expect(log.getByText('このセッションにはまだメッセージがありません')).toBeVisible();

  let releaseTranscript!: () => void;
  const transcriptGate = new Promise<void>((resolve) => { releaseTranscript = resolve; });
  let holdTranscript = false;
  await page.route('**/api/sessions/*/transcript?*', async (route) => {
    if (holdTranscript) await transcriptGate;
    await route.continue();
  });

  holdTranscript = true;
  await say(page, 'を見て');
  await expect.poll(async () => {
    const detail = await hub.harness.api<{ turns: Array<{ state: string }> }>(`/sessions/${chat.id}`);
    return detail.turns.some((turn) => turn.state === 'accepted' || turn.state === 'running');
  }, { timeout: 30_000 }).toBe(true);
  const tile = log.getByRole('button', { name: 'shot.png を拡大' });
  try {
    await expect(tile).toBeVisible();
    const pendingTile = await tile.elementHandle();
    await tile.click();
    const dialog = page.getByRole('dialog', { name: 'shot.png' });
    await expect(dialog.getByRole('img', { name: 'shot.png' })).toBeVisible();

    holdTranscript = false;
    releaseTranscript();
    await expect.poll(() => pendingTile!.evaluate((element) => element.isConnected)).toBe(false);
    await expect(log.getByRole('img', { name: 'shot.png' })).toBeVisible();
    await expect(dialog.getByRole('img', { name: 'shot.png' })).toBeVisible();
    const updatedTile = log.getByRole('button', { name: 'shot.png を拡大' });
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await expect(updatedTile).toBeFocused();
  } finally {
    holdTranscript = false;
    releaseTranscript();
  }
});

test('returns focus to the image tile when its pending message is recorded after the lightbox closes', async ({ page }) => {
  test.setTimeout(120_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  const chat = await hub.harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  await open(page, chat.id);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.locator('input[type="file"]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByRole('list', { name: '添付' }).getByRole('img', { name: 'shot.png' })).toBeVisible();
  await page.reload();
  const log = page.getByRole('region', { name: '会話ログ' });
  await expect(log.getByText('このセッションにはまだメッセージがありません')).toBeVisible();

  let releaseTranscript!: () => void;
  const transcriptGate = new Promise<void>((resolve) => { releaseTranscript = resolve; });
  let holdTranscript = false;
  await page.route('**/api/sessions/*/transcript?*', async (route) => {
    if (holdTranscript) await transcriptGate;
    await route.continue();
  });
  holdTranscript = true;
  await say(page, 'を見て');
  await expect.poll(async () => {
    const detail = await hub.harness.api<{ turns: Array<{ state: string }> }>(`/sessions/${chat.id}`);
    return detail.turns.some((turn) => turn.state === 'accepted' || turn.state === 'running');
  }, { timeout: 30_000 }).toBe(true);
  const tile = log.getByRole('button', { name: 'shot.png を拡大' });
  try {
    await expect(tile).toBeVisible();
    const pendingTile = await tile.elementHandle();
    await tile.click();
    const dialog = page.getByRole('dialog', { name: 'shot.png' });
    await expect(dialog.getByRole('img', { name: 'shot.png' })).toBeVisible();
    await dialog.getByRole('button', { name: '閉じる' }).click();
    await expect(dialog).toHaveCount(0);
    // Claude may take seconds to start: the record comes long after the lightbox closed.
    await page.waitForTimeout(2_000);
    await expect(tile).toBeFocused();

    holdTranscript = false;
    releaseTranscript();
    await expect.poll(() => pendingTile!.evaluate((element) => element.isConnected)).toBe(false);
    await expect(log.getByRole('button', { name: 'shot.png を拡大' })).toBeFocused();
  } finally {
    holdTranscript = false;
    releaseTranscript();
  }
});

test('names another chat with @, sends its number and draws it as a token, also at 320px', async ({ page }) => {
  test.setTimeout(90_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  type Chat = { id: number; number: number };
  const create = () => hub.harness.api<Chat>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  const other = await create();
  const writer = await create();
  await open(page, writer.id);
  await box(page).pressSequentially(`相手は @${other.number}`);
  await page.getByRole('option', { name: new RegExp(`W-${other.number}`) }).click();
  await expect(box(page)).toHaveValue(`相手は @W-${other.number} `);
  const chips = page.getByRole('list', { name: 'この発言の相手' });
  await expect(chips).toContainText(`W-${other.number}`);
  // Backspace behind the number takes all of it, and the browser can undo that.
  await box(page).press('Backspace');
  await box(page).press('Backspace');
  await expect(box(page)).toHaveValue('相手は ');
  await box(page).press('ControlOrMeta+z');
  await expect(box(page)).toHaveValue(`相手は @W-${other.number}`);
  await box(page).press('End');
  await box(page).pressSequentially(' ');
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: '送信（Ctrl/Cmd+Enter）' }).click();
  const log = page.getByRole('region', { name: '会話ログ' });
  await expect(log.getByRole('button', { name: new RegExp(`@W-${other.number}`) })).toBeVisible({ timeout: 30_000 });
  await expect(log).not.toContainText('azito-references');
});

test('moves a conversation a user started in a terminal window into a chat by pressing "chat"', async ({ page }) => {
  test.setTimeout(90_000);
  const { harness, projectDir, projectId } = hub;
  const conversation = randomUUID();
  // The record and what its hook said: the scripted CLI writes neither.
  const folder = path.join(harness.claudeConfigDir, 'projects', projectDir.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const line = (type: 'user' | 'assistant', message: object) => JSON.stringify({ type, uuid: randomUUID(), cwd: projectDir, sessionId: conversation, timestamp: new Date().toISOString(), message });
  fs.writeFileSync(path.join(folder, `${conversation}.jsonl`), [
    line('user', { role: 'user', content: '端末で始めた話' }),
    line('assistant', { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '端末の返事' }] }),
  ].join('\n') + '\n');
  await harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', path: projectDir }) });
  await harness.tmux(['new-session', '-d', '-s', 'e2e-user', '-n', 'mine', '-c', projectDir]);
  // The list names a window by its pane's title once that is read: the same as the label, so that either shows.
  await harness.tmux(['select-pane', '-t', 'e2e-user:mine', '-T', '移す窓']);
  await harness.tmux(['send-keys', '-t', 'e2e-user:mine', `claude --resume ${conversation}`, 'Enter']);
  await expect.poll(async () => (await harness.tmux(['capture-pane', '-p', '-t', 'e2e-user:mine'])).stdout).toContain('fake claude CLI');
  await harness.api(`/projects/${projectId}/windows`, { method: 'POST', body: JSON.stringify({ server_name: 'local', tmux_target: 'e2e-user:mine', label: '移す窓', window_type: 'agent', worker_type: 'claude' }) });
  const paneId = (await harness.tmux(['display-message', '-p', '-t', 'e2e-user:mine', '#{pane_id}'])).stdout.trim();
  const hook = await fetch(`${harness.baseUrl}/api/webhooks/agent-activity`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${harness.webhookToken}` },
    body: JSON.stringify({ serverName: 'local', sessionName: 'e2e-user', windowName: 'mine', windowIndex: 0, paneIndex: 0, muxPaneRef: paneId, event: 'session', sessionId: conversation, claudeConfigDir: harness.claudeConfigDir }),
  });
  expect(hook.ok).toBe(true);

  await open(page);
  await page.getByText('移す窓').first().click();
  await page.getByRole('tab', { name: 'チャット' }).click();
  const dialog = page.getByRole('dialog', { name: '端末なしのチャットに移す' });
  // Something is written in the window's chat first: the move takes it along.
  await dialog.getByRole('button', { name: '見た目だけ切り替える' }).click();
  await box(page).fill('書きかけ');
  await page.getByRole('button', { name: '端末なしのチャットに移す' }).click();
  await dialog.getByRole('button', { name: '移す', exact: true }).click();

  await expect(page.getByText('端末の返事')).toBeVisible();
  await expect(box(page)).toHaveValue('書きかけ');
  await expect.poll(async () => (await harness.tmux(['list-windows', '-a', '-F', '#{window_name}'])).stdout).not.toContain('mine');
  await say(page, '続き');
  await expect(page.getByText('done', { exact: true })).toBeVisible();
});

test('sends a file with no words, and names the chat after it', async ({ page }) => {
  const chat = await hub.harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  await open(page, chat.id);
  await page.locator('input[type="file"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  const send = page.getByRole('button', { name: '送信（Ctrl/Cmd+Enter）' });
  await expect(send).toBeEnabled();
  await send.click();

  const log = page.getByRole('region', { name: '会話ログ' });
  await expect(log.getByRole('button', { name: /notes\.txt/ })).toBeVisible();
  await expect(log.locator('.thread-bubble').filter({ hasText: 'attachments' })).toHaveCount(0);
  await expect.poll(async () => (await hub.harness.api<{ session: { title: string | null } }>(`/sessions/${chat.id}`)).session.title).toBe('notes.txt');
});

test('lists what is scheduled, asks to stop it, and asks before archiving, also at 320px', async ({ page }) => {
  test.setTimeout(90_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  const chat = await hub.harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  await page.setViewportSize({ width: 320, height: 640 });
  await open(page, chat.id);
  const session = page.locator('.chat-session:visible');
  const scheduled = session.getByRole('region', { name: '予約' });
  await say(page, 'cron:3600000');
  await expect(scheduled.getByRole('listitem')).toContainText(['job 3600000']);
  await expect(scheduled.getByRole('listitem')).toContainText(['次回']);
  const beyond = () => page.evaluate(() => [...document.querySelectorAll('.chat-schedules, .chat-schedules *')]
    .filter((element) => element.getBoundingClientRect().right > 320.5).length);
  expect(await beyond()).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  // By keyboard: asked about, then sent as an ordinary message.
  await scheduled.getByRole('button', { name: 'すべて止める' }).press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: 'すべて止める' }).press('Enter');
  const log = page.getByRole('region', { name: '会話ログ' });
  await expect(log.getByText('このチャットの予約をすべて取り消してください', { exact: false })).toBeVisible();
  // This `claude` does not cancel for it: what is left stays on the list, and can be asked for again.
  await expect(scheduled.getByRole('button', { name: 'すべて止める' })).toBeEnabled();
  await expect(scheduled.getByRole('listitem')).toHaveCount(1);

  await session.getByRole('button', { name: 'チャットの操作' }).click();
  await page.getByRole('menuitem', { name: 'アーカイブ' }).click();
  const archive = page.getByRole('alertdialog');
  await expect(archive).toContainText('アーカイブすると、このチャットの予約は動かなくなります。');
  await archive.getByRole('button', { name: 'キャンセル' }).click();

  await say(page, 'cron-delete');
  await expect(scheduled).toHaveCount(0);
});

test('shows a message between two chats as a row in both, also at the narrowest width', async ({ page }) => {
  test.setTimeout(90_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await open(page);
  const chats = () => hub.harness.api<{ id: number; number: number }[]>(`/sessions?projectId=${hub.projectId}`);
  const log = page.getByRole('region', { name: '会話ログ' });
  const startChat = async (first: string) => {
    const before = new Set((await chats()).map((chat) => chat.id));
    await page.getByRole('button', { name: 'チャット', exact: true }).click();
    await page.getByRole('button', { name: '新しいチャット' }).click();
    await page.getByRole('textbox', { name: '最初の発言' }).fill(first);
    await page.getByRole('button', { name: '開始' }).click();
    await expect(log.getByText('done', { exact: true })).toHaveCount(1, { timeout: 30_000 });
    return (await chats()).find((chat) => !before.has(chat.id))!;
  };
  const sender = await startChat('送る側');
  const receiver = await startChat('受ける側');
  await hub.enableMessaging(sender.number);
  await hub.enableMessaging(receiver.number);
  await hub.harness.api('/messages', { method: 'POST', body: JSON.stringify({ from: `W-${sender.number}`, to: `W-${receiver.number}`, text: '型を直しました' }) });

  const showChat = async (id: number) => page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}?chat=${id}`);
  const row = (heading: string) => log.locator('.message-row').filter({ hasText: heading });
  await showChat(receiver.id);
  await expect(row('からの連絡').getByText('型を直しました')).toBeVisible({ timeout: 30_000 });
  await expect(log).not.toContainText('連絡が 1 件届いています');

  await showChat(sender.id);
  const sent = row('へ連絡しました');
  await expect(sent.locator('.message-state')).toHaveText(/待っています|届きました|読みました/, { timeout: 30_000 });
  await expect(sent.getByText('型を直しました')).toBeHidden();
  await sent.locator('summary').press('Enter');
  await expect(sent.getByText('型を直しました')).toBeVisible();

  await page.setViewportSize({ width: 320, height: 640 });
  const beyond = () => page.evaluate(() => [...document.querySelectorAll('.message-row *')]
    .filter((element) => !element.classList.contains('sr-only') && element.getBoundingClientRect().right > 320.5).length);
  await expect.poll(beyond).toBe(0);
  const middle = async (selector: string) => {
    const box = (await sent.locator(selector).boundingBox())!;
    return box.y + box.height / 2;
  };
  expect(Math.abs(await middle('.tool-run-chevron') - await middle('.message-row-title'))).toBeLessThan(4);
  expect(await middle('.message-state') - await middle('.message-row-title')).toBeGreaterThan(8);
});

test('gives the answer of a confirmation back to the chat that asked, which goes on', async ({ page }) => {
  test.setTimeout(90_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  const created = await hub.harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  await open(page, created.id);
  await say(page, 'こんにちは');
  await expect(page.getByText('done', { exact: true })).toHaveCount(1);
  const { session } = await hub.harness.api<{ session: { harnessSessionId: string } }>(`/sessions/${created.id}`);
  const asked = await hub.mcpTool(session.harnessSessionId, 'ask_confirm', {
    title: 'Which way', irreversible: false, evidence: [{ type: 'reason', text: 'why' }], options: [{ id: 'a', label: 'Left' }, { id: 'b', label: 'Right' }],
  });
  const { id } = JSON.parse(asked.text) as { id: string };
  const action = (await hub.harness.api<{ id: number; requestId: string; rev: number }[]>('/actions?state=open')).find((item) => item.requestId === id)!;
  await hub.harness.api('/held-answers', {
    method: 'POST',
    body: JSON.stringify({ id: randomUUID(), source: 'action', itemId: String(action.id), rev: String(action.rev), answer: { action: 'choose', optionId: 'b' } }),
  });
  // Sent 5 seconds later; the chat then goes on with it.
  await expect(page.getByText(`[AZITO] 確認への答え（id: ${id}）`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('done', { exact: true })).toHaveCount(2);
});

test('a permission chosen on the screen of actions reaches the chat: once, and for the rest of the chat', async ({ page }) => {
  test.setTimeout(120_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  const { id } = await hub.harness.api<{ id: number }>('/sessions', {
    method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', permissionMode: 'default' }),
  });
  const chat = () => hub.harness.api<{ requests: { state: string }[]; turns: { state: string }[]; session: { number: number } }>(`/sessions/${id}`);
  const send = (text: string) => hub.harness.api(`/sessions/${id}/turns`, { method: 'POST', body: JSON.stringify({ id: randomUUID(), text }) });
  const open = async () => (await chat()).requests.filter((request) => request.state === 'open').length;
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(hub.harness.baseUrl);
  await page.getByRole('button', { name: /^アクション/ }).click();

  /** Opens the one permission request of this chat in the detail, chooses and sends. */
  const allow = async (choice: string) => {
    await page.locator('.action-row', { hasText: 'Bash' }).getByRole('button', { name: '開く', exact: true }).click();
    const detail = page.getByRole('region', { name: '詳細' });
    await expect(detail.getByRole('button', { name: `会話 W-${(await chat()).session.number} を開く` })).toBeVisible();
    await detail.getByRole('radio', { name: choice }).click();
    await detail.getByRole('button', { name: '送る' }).click();
    // Sent 5 seconds later; the request is then delivered to claude.
    await expect.poll(open, { timeout: 30_000 }).toBe(0);
    await expect.poll(async () => (await chat()).requests.at(-1)!.state, { timeout: 30_000 }).toBe('delivered');
  };

  await send('permit:once-only');
  await allow('1 回だけ');
  // Once: the same command is asked about again.
  await send('permit:once-only');
  await expect.poll(open).toBe(1);
  await allow('この会話の間');
  // For the rest of the chat: the same command runs without being asked about.
  await expect.poll(async () => (await chat()).turns.at(-1)!.state).toBe('completed');
  const asked = (await chat()).requests.length;
  await send('permit:once-only');
  await expect.poll(async () => (await chat()).turns.map((turn) => turn.state)).toEqual(['completed', 'completed', 'completed']);
  expect((await chat()).requests.length).toBe(asked);
});
