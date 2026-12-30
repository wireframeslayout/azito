// A thread of the new screen: two conversations, archived and restored, through a real hub and a scripted `claude`.
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

async function open(page: Page, threadId: number): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/?thread=${threadId}`);
}

const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

const tabOf = (page: Page, name: string) => page.getByRole('tablist', { name: '会話' }).getByRole('tab', { name: new RegExp(name) });
const input = (page: Page) => page.getByRole('combobox', { name: 'プロンプトを入力…' }).filter({ visible: true });
const addSubchat = async (page: Page) => {
  await page.getByRole('button', { name: 'タブを追加' }).click();
  await page.getByRole('menuitem', { name: 'サブチャット' }).click();
};
const menu = async (page: Page, item: string) => {
  await page.getByRole('button', { name: 'スレッドのメニュー' }).click();
  await page.getByRole('menuitem', { name: item }).click();
};

test('two conversations of a thread are both read after it is archived and restored', async ({ page }) => {
  test.setTimeout(120_000);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '確かめのスレッド', projectId: hub.projectId }) });
  await open(page, id);

  // No conversation yet: the form is there from the start, with the focus where one writes.
  const first = page.getByRole('textbox', { name: '最初の発言' });
  await expect(first).toBeFocused();
  await first.fill('ひとつめ');
  await page.getByRole('button', { name: '開始' }).click();
  await page.getByRole('alertdialog', { name: 'このフォルダーを信頼しますか' }).getByRole('button', { name: '信頼する' }).click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);

  await addSubchat(page);
  await first.fill('ふたつめ');
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByRole('tab', { name: 'ふたつめ', exact: true }).filter({ visible: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  // It is in the row of conversations too, where it is read on.
  await page.getByRole('button', { name: 'ふたつめ を閉じる' }).click();
  await tabOf(page, 'ふたつめ').click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  await input(page).fill('書きかけ');
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await overflows(page)).toBe(false);
  await page.setViewportSize({ width: 1280, height: 720 });

  await menu(page, 'アーカイブする');
  const ask = page.getByRole('alertdialog', { name: 'アーカイブする' });
  await expect(ask).toContainText('未回答の確認: 0');
  await ask.getByRole('button', { name: 'アーカイブする' }).click();
  await expect(page.getByText('アーカイブ済みのスレッドです').filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'タブを追加' })).toHaveCount(0);

  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(page.getByText('アーカイブ済みのスレッドです').filter({ visible: true })).toHaveCount(0);
  await expect(input(page)).toHaveValue('書きかけ');
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  await tabOf(page, 'ひとつめ').click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);

  // The keyboard: a dialog closed gives the focus back to the button that opened the menu.
  for (const item of ['名前を変える', 'サブスレッドを作る']) {
    await menu(page, item);
    const dialog = page.getByRole('dialog', { name: item });
    // Escape is the dialog's once it has taken the focus.
    await expect(dialog.getByRole('textbox', { name: '題名' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'スレッドのメニュー' })).toBeFocused();
  }
  await addSubchat(page);
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(page.getByRole('button', { name: 'タブを追加' })).toBeFocused();
});
