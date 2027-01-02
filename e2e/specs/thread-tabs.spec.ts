// The tabs and panes inside a thread of the new screen: a conversation beside the conversations, kept across a reload,
// dragged between panes, and nothing of a hidden thread seen through the one in front.
import path from 'node:path';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const rowOf = (page: Page, name: string) => page.getByRole('tablist', { name }).getByRole('tab');
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

async function thread(page: Page, title: string): Promise<number> {
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title, projectId: hub.projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill(`${title}の発言`);
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
  return id;
}

/** With one conversation there is no row of them: the thread's menu puts it to the right. */
async function openRight(page: Page): Promise<void> {
  await page.locator('.thread-header').filter({ visible: true }).getByRole('button', { name: 'スレッドのメニュー' }).click();
  await page.getByRole('menuitem', { name: '右に開く' }).click();
}

/** Another screen of the same browser adds a conversation to the thread. */
async function addElsewhere(context: BrowserContext, id: number, text: string): Promise<void> {
  const other = await context.newPage();
  await other.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await other.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).click();
  await other.getByRole('menuitem', { name: 'サブチャット' }).click();
  await other.getByRole('textbox', { name: '最初の発言' }).filter({ visible: true }).fill(text);
  await other.getByRole('button', { name: '開始' }).click();
  await expect(other.getByText('done', { exact: true }).filter({ visible: true })).not.toHaveCount(0);
  await other.close();
}

test('tabs inside a thread are split, dragged, brought back and hidden with their thread', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await thread(page, 'ひとつめ');
  // The conversations alone have their row too.
  await expect(page.getByRole('tab', { name: 'チャット', exact: true })).toHaveCount(1);

  await openRight(page);
  await expect(rowOf(page, '左のタブ')).toHaveText([/チャット/]);
  await expect(rowOf(page, '右のタブ')).toHaveCount(1);
  await shot(page, 'wide-split');

  // The divider moves, and the split comes back after a reload as it was.
  const divider = page.getByRole('separator', { name: '区画の境目' });
  await divider.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
  const ratio = await divider.getAttribute('aria-valuenow');
  await page.reload();
  await expect(rowOf(page, '右のタブ')).toHaveCount(1);
  await expect(page.getByRole('separator', { name: '区画の境目' })).toHaveAttribute('aria-valuenow', ratio!);

  // A tab inside dragged onto the lower edge of its pane's content, into a third pane under it.
  const second = rowOf(page, '右のタブ').first();
  await page.getByRole('button', { name: '分割をやめる' }).click();
  await expect(rowOf(page, '開いているタブ').filter({ visible: true })).toHaveCount(3);
  const inner = page.locator('.next-tab-split .next-tab-split');
  const box = (await inner.boundingBox())!;
  const chatTab = page.locator('.next-tab-split .next-tab-split .next-tabbar [role="tab"]').last();
  await chatTab.dragTo(inner, { targetPosition: { x: box.width / 2, y: box.height - 20 } });
  await expect(page.getByRole('separator', { name: '区画の境目' })).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(second).toHaveCount(0);
  await shot(page, 'stacked');

  // A second thread: nothing of the first one's tabs shows through, and a tab of the screen is dragged to a pane of its own
  // over the tabs inside.
  await thread(page, 'ふたつめ');
  const hidden = page.getByRole('main').getByText('ひとつめの発言');
  await expect(hidden.filter({ visible: true })).toHaveCount(0);
  await shot(page, 'behind');
  const outer = page.locator('.next-tab-split').first();
  const whole = (await outer.boundingBox())!;
  await page.getByRole('tab', { name: /ひとつめ/ }).first().dragTo(outer, { targetPosition: { x: whole.width - 20, y: whole.height / 2 } });
  await expect(rowOf(page, '右のタブ').filter({ hasText: 'ひとつめ' })).toHaveCount(1);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.getByRole('tab', { name: /ひとつめ/ }).first().click();
    await expect.poll(() => noSideScroll(page)).toBe(true);
    await shot(page, `narrow-${width}`);
    await page.getByRole('tab', { name: 'チャット', exact: true }).filter({ visible: true }).click();
    await expect.poll(() => noSideScroll(page)).toBe(true);
    await shot(page, `narrow-${width}-chat`);
  }
});

for (const [language, large] of [['ja', false], ['en', false], ['ja', true], ['en', true]] as const) {
  test(`the narrowest pane keeps a tab, "+", the conversation's "…" and the split's button in sight (${language}${large ? ', large text' : ''})`, async ({ page }) => {
    test.setTimeout(150_000);
    const words = language === 'ja'
      ? { first: '最初の発言', start: '開始', thread: 'スレッドのメニュー', right: '右に開く', border: '区画の境目', chat: 'チャット', add: 'タブを追加', menu: /^チャットの操作/, merge: '分割をやめる', messages: /^連絡 \d+ 件$/ }
      : { first: 'First message', start: 'Start', thread: 'Thread menu', right: 'Open to the right', border: 'Pane divider', chat: 'Chat', add: 'Add a tab', menu: /^Chat actions/, merge: 'Stop splitting', messages: /^\d+ messages?$/ };
    await page.setViewportSize({ width: 940, height: 800 });
    await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
    await page.addInitScript(([token, lang]) => {
      sessionStorage.setItem('azito_ui_token', token!);
      localStorage.setItem('azito-language', lang!);
      localStorage.setItem('azito.workspaceFrame', 'next');
    }, [hub.harness.uiToken, language]);
    const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: `幅 ${language}${large}`, projectId: hub.projectId }) });
    await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
    await page.getByRole('textbox', { name: words.first }).filter({ visible: true }).fill('狭い区画');
    await page.getByRole('button', { name: words.start }).click();
    await expect(page.getByText('done', { exact: true }).filter({ visible: true })).toHaveCount(1);
    // With messages to count, the most a conversation's "…" holds.
    const { conversationList } = await hub.harness.api<{ conversationList: { number: number }[] }>(`/threads/${id}`);
    await hub.enableMessaging(conversationList[0].number);
    // As large as a reader's own larger text makes them: the sizes are the theme's tokens.
    if (large) await page.addStyleTag({ content: ':root { --font-2xs: 15px; --font-xs: 17px; --font-sm: 18px; --font-md: 20px; }' });
    await page.locator('.thread-header').filter({ visible: true }).getByRole('button', { name: words.thread }).click();
    await page.getByRole('menuitem', { name: words.right }).click();
    const rows = page.locator('.thread-view .next-tabbar').filter({ visible: true });
    await expect(rows).toHaveCount(2);

    // The divider to either end: each pane is the narrowest it can be in turn.
    for (const [key, pane] of [['ArrowLeft', 0], ['ArrowRight', 1]] as const) {
      const divider = page.getByRole('separator', { name: words.border });
      await divider.focus();
      for (let i = 0; i < 20; i++) await page.keyboard.press(key);
      const row = rows.nth(pane);
      const more = row.getByRole('button', { name: words.menu });
      await expect(more).toBeVisible();

      const bounds = (await row.boundingBox())!;
      expect(bounds.width).toBeLessThan(330);
      const wanted = [row.getByRole('tab').first(), row.getByRole('button', { name: words.add }), more, ...(pane === 1 ? [row.getByRole('button', { name: words.merge })] : [])];
      const boxes = await Promise.all(wanted.map(async (item) => (await item.boundingBox())!));
      console.log('ROW', language, large, pane, Math.round(bounds.width), boxes.map((box) => `${Math.round(box.x - bounds.x)}+${Math.round(box.width)}`).join(' '), await more.getAttribute('aria-label'));
      for (const box of boxes.slice(1)) {
        expect(box.x).toBeGreaterThanOrEqual(bounds.x);
        expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 0.5);
      }
      // A tab's worth of the tabs is in sight before "+".
      expect(boxes[1].x - boxes[0].x).toBeGreaterThanOrEqual(Math.min(boxes[0].width, 80));
      await shot(page, `narrowest-${language}-${large ? 'large' : 'normal'}-${pane}`);
      // The row of the menu opens the panel under "…", and closing it comes back.
      await more.click();
      await page.getByRole('menuitem', { name: words.messages }).click();
      await expect(page.locator('.messages-panel')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
    }
  });
}

test('an open list of messages is closed when its button\'s row moves, and opens and closes as before', async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await context.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const id = await thread(page, '面');
  const { conversationList } = await hub.harness.api<{ conversationList: { number: number }[] }>(`/threads/${id}`);
  await hub.enableMessaging(conversationList[0].number);
  await page.reload();
  const messages = page.getByRole('button', { name: /^連絡 \d+ 件$/ }).filter({ visible: true });
  const list = page.locator('.messages-panel');
  await messages.click();
  await expect(list).toBeVisible();
  await addElsewhere(context, id, '面を開いている間の会話');
  await expect(page.locator('.thread-conversations').filter({ visible: true })).toHaveCount(1);
  await expect(list).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^チャットの操作/ }).filter({ visible: true })).toBeFocused();
  await messages.click();
  await expect(list).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
});

test('the focus comes back to the conversation\'s "…" when what had it is gone: a dialog over a row that moved, and back from the CLI', async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId: hub.projectId, serverName: 'local', path: hub.projectDir }) });
  await context.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const id = await thread(page, '戻り先');
  const more = page.getByRole('button', { name: /^チャットの操作/ }).filter({ visible: true });

  // While the settings are open, another screen adds a conversation: the buttons go to the row of conversations.
  await more.click();
  await page.getByRole('menuitem', { name: '設定' }).click();
  const settings = page.getByRole('dialog', { name: '設定' });
  await expect(settings).toBeVisible();
  await addElsewhere(context, id, '別の画面の会話');
  await expect(page.locator('.thread-conversations').filter({ visible: true })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(more).toBeFocused();

  // To the CLI. Asked back at the conversation's own input and given up: the focus is not left on nothing.
  await page.getByRole('button', { name: /^CLI で開く/ }).filter({ visible: true }).click();
  await expect.poll(async () => (await hub.harness.tmux(['list-windows', '-a', '-F', '#{window_name}'])).stdout).toContain('g2-chat-');
  const cli = page.getByRole('tab', { name: '戻り先の発言', exact: true });
  await expect(cli).toHaveAttribute('aria-selected', 'true');
  // The window that is starting may come to the front once more.
  await expect(async () => {
    await page.getByRole('tab', { name: '戻り先', exact: true }).click();
    await expect(page.getByText('CLI で使用中です。チャットは閲覧のみです。')).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.locator('.thread-view').getByRole('button', { name: 'チャットに戻る' }).filter({ visible: true }).click();
  await page.getByRole('button', { name: 'このチャットの会話' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'キャンセル' }).click();
  await expect(more).toBeFocused();

  // Asked at the CLI window's button, which leads back to the conversation.
  await cli.click();
  await page.getByRole('button', { name: 'チャットに戻る' }).filter({ visible: true }).click();
  await page.getByRole('button', { name: 'このチャットの会話' }).click();
  await page.getByRole('button', { name: '終了して戻る' }).click();
  await expect(page.getByRole('button', { name: 'チャットに戻る' }).filter({ visible: true })).toHaveCount(0);
  await expect(more).toBeFocused();

  // The screen becomes narrow: the conversation's menu is gone into the thread's.
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.locator('.thread-header').filter({ visible: true }).getByRole('button', { name: 'スレッドのメニュー' })).toBeFocused();
});
