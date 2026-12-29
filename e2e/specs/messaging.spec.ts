// Messages between conversations from the screen: turned on in two chats, sent, counted, read and turned off again.
import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => {
  hub = await startChatHub();
  // How busy the machine is, is not what is tested here.
  await hub.harness.api('/settings/resource-guard', { method: 'PUT', body: JSON.stringify({ enabled: false }) });
});
test.afterAll(async () => { await hub.stop(); });

type Chat = { id: number; number: number; harnessSessionId: string };

async function open(page: Page, chatId: number): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/workspace/${hub.projectId}?chat=${chatId}`);
}

/** What reaches past the right edge of the window, of the page and of the messages' own surfaces. */
async function expectWithinWidth(page: Page, width: number): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  expect(await page.evaluate((limit) => [...document.querySelectorAll('[role="dialog"] *, .messages-button')]
    .filter((element) => !element.closest('[inert]') && element.getBoundingClientRect().right > limit + 0.5).length, width)).toBe(0);
}

test('turns messaging on, counts and shows what was sent, and turns it off, also by keyboard and at 320px', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  const create = () => hub.harness.api<Chat>('/sessions', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local' }) });
  const sender = await create();
  const receiver = await create();
  for (const [chat, text] of [[sender, '画面の改修'], [receiver, 'API の改修']] as const) {
    await hub.harness.api(`/sessions/${chat.id}/turns`, { method: 'POST', body: JSON.stringify({ id: randomUUID(), text }) });
    await expect.poll(() => hub.given(text)).toBe(1);
  }
  const shot = async (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  const chat = page.locator('.chat-session:visible');
  const menuButton = chat.getByRole('button', { name: 'チャットの操作' });
  const countButton = chat.locator('.messages-button');
  const item = page.getByRole('menuitemcheckbox', { name: 'ほかの会話と連絡する' });
  const dialog = page.getByRole('dialog');

  async function turnOn(id: number): Promise<void> {
    await open(page, id);
    await menuButton.click();
    await item.click();
    await expect(dialog).toContainText('オンにした会話どうしで');
    await dialog.getByRole('button', { name: 'オンにする' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(countButton).toBeVisible();
  }
  await turnOn(receiver.id);
  await turnOn(sender.id);

  const send = () => hub.mcpTool(sender.harnessSessionId, 'message_send', { to: `W-${receiver.number}`, text: '型を直しました。確認してください' });
  expect((await send()).isError).toBeUndefined();

  // The sender's heading counts it, and the list and the exchange show it.
  await expect(countButton).toHaveAccessibleName('連絡 1 件', { timeout: 30_000 });
  await countButton.focus();
  await page.keyboard.press('Enter');
  const row = dialog.locator(`[data-peer="W-${receiver.number}"]`);
  await expect(row).toContainText('API の改修');
  await expect(row).toBeFocused();
  await shot('list-desktop');
  await page.keyboard.press('Enter');
  await expect(dialog.locator('.messages-bubble-text')).toHaveText(['型を直しました。確認してください']);
  await expect(dialog.getByRole('button', { name: '戻る' })).toBeFocused();
  await shot('thread-desktop');
  await page.keyboard.press('Enter');
  await expect(row).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(countButton).toBeFocused();

  await page.setViewportSize({ width: 320, height: 640 });
  await countButton.click();
  await expect(row).toBeVisible();
  await expectWithinWidth(page, 320);
  await shot('list-320');
  await row.click();
  await expect(dialog.locator('.messages-bubble-text')).toBeVisible();
  await expectWithinWidth(page, 320);
  await shot('thread-320');
  await dialog.getByRole('button', { name: '会話を開く' }).click();
  await expect(chat.getByRole('heading', { level: 2 })).toContainText(`W-${receiver.number}`);

  // Turned off from the switch under the list: nothing can be sent any more.
  await open(page, sender.id);
  await countButton.click();
  await dialog.locator('label.toggle').click();
  await expect(dialog.getByRole('checkbox', { name: 'ほかの会話と連絡する' })).not.toBeChecked();
  await expect.poll(async () => (await send()).isError).toBe(true);

  // Asked again from the switch, at 320px: the confirmation fits, and cancelling gives the focus back.
  await dialog.locator('label.toggle').click();
  // The closed sheet of the list is still in the page, hidden: the confirmation is named.
  const confirmation = page.getByRole('dialog', { name: 'ほかの会話と連絡する' });
  await expect(confirmation).toContainText('オンにした会話どうしで');
  await expect(confirmation.getByRole('button', { name: 'オンにする' })).toBeEnabled();
  await expectWithinWidth(page, 320);
  await shot('confirm-320');
  await confirmation.getByRole('button', { name: 'キャンセル' }).click();
  await expect(countButton).toBeFocused();
});
