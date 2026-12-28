// ウィンドウ・ペイン
import fs from 'node:fs';
import type { Locator } from '@playwright/test';
import { write, type Write, type Ctx } from '../types';
import { button, confirm, item } from './common';

/** The row of a registered window in the objects list. */
const row = async (ctx: Ctx, label: string): Promise<Locator> => {
  await ctx.page.getByPlaceholder('タイトル・ID・ブランチで検索…').fill(label);
  const found = ctx.page.locator('.row-hover').filter({ visible: true }).first();
  await found.waitFor();
  return found;
};
const menu = (label: string, name: string | RegExp) => async (ctx: Ctx) => {
  await (await row(ctx, label)).click({ button: 'right' });
  await item(ctx, name).click();
};
/** A menu entry that asks for a name, then its confirmation. */
const rename = (label: string, name: string) => async (ctx: Ctx) => {
  // The name is asked with the browser's own prompt.
  ctx.page.once('dialog', (dialog) => void dialog.accept('parity-renamed'));
  await menu(label, name)(ctx);
};
const confirmed = (label: string, name: string) => async (ctx: Ctx) => {
  await menu(label, name)(ctx);
  await confirm(ctx).catch(() => undefined);
};

/** The list of sessions and windows of a server's page. */
const windowTree = async (ctx: Ctx) => {
  await button(ctx, /parity:shell/).click();
  await ctx.page.getByText(/SESSIONS/i).waitFor();
};

/**
 * Without a misao daemon the local listing is "partial", and the page then turns off what changes windows. The listing
 * without that mark is what a machine with both has.
 */
const WHOLE_LISTING = { 'GET /api/servers/:name/sessions': (body: unknown) => ({ ...(body as object), unavailable: [] }) };

/** The split window's panes, opened in the objects list: its chevron stands left of the row. */
const expandSplit = async (ctx: Ctx) => {
  await ctx.page.getByPlaceholder('タイトル・ID・ブランチで検索…').fill('parity-split');
  const label = ctx.page.getByText('W-3', { exact: true }).filter({ visible: true }).first();
  await label.waitFor();
  const box = (await label.boundingBox())!;
  // The chevron stands at the left edge of the list, level with the row.
  await ctx.page.mouse.click(125, box.y + box.height / 2);
  await ctx.page.waitForTimeout(800);
};

/** The second pane's row (panes are named by tmux's ids). */
const secondPane = ({ page }: Ctx) => page.getByText(/^%\d+$/).filter({ visible: true }).nth(1);

/** The split window's panes, opened by the chevron before its id (works on a phone too). */
const openSplit = async (ctx: Ctx) => {
  await ctx.page.getByPlaceholder('タイトル・ID・ブランチで検索…').filter({ visible: true }).first().fill('parity-split');
  await ctx.page.getByText('W-3', { exact: true }).filter({ visible: true }).first().locator('xpath=preceding::span[@aria-expanded][1]').click();
};

/** The command of an agent is typed into the new window, then started there: one operation, two routes. */
const addAgentWindow = async (ctx: Ctx) => {
  const dialog = ctx.page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: '例: dev' }).fill('parity-command');
  await dialog.getByRole('combobox').last().selectOption({ label: 'Claude Code' });
  const launched = ctx.page.waitForRequest(/launch-agent/);
  await button(ctx, '作成して追加').click();
  await launched;
};

export const windowWrites: Write[] = [
  write('PUT /api/windows/:id', 'sidebar-オブジェクト', rename('parity-chat', 'ラベルを変更')),
  write('PUT /api/windows/:id/rename', 'sidebar-オブジェクト', rename('parity-chat', 'ウィンドウ名を変更')),
  write('POST /api/windows/:id/capture-panes', 'sidebar-オブジェクト', confirmed('parity-chat', 'ペインをキャプチャ')),
  write('POST /api/windows/:id/sleep', 'sidebar-オブジェクト', confirmed('parity-chat', 'スリープ')),
  write('DELETE /api/windows/:id', 'sidebar-オブジェクト', confirmed('parity-chat', 'プロジェクトから切り離す')),
  write('DELETE /api/windows/:id/kill', 'sidebar-オブジェクト', confirmed('parity-chat', 'ウィンドウを削除')),
  write('POST /api/windows/:id/panes', 'chat-window', async (ctx) => { await button(ctx, '水平分割').click(); }),
  write('POST /api/servers/:name/mux/workspaces/:workspace/windows', 'workspace', async (ctx) => {
    await button(ctx, /ターミナル を追加/).click();
    await button(ctx, '作成して追加').click();
  }),
  write('POST /api/projects/:id/windows', 'add-window', async (ctx) => {
    await ctx.page.getByRole('dialog').getByRole('textbox', { name: '例: dev' }).fill('parity-new-window');
    await button(ctx, '作成して追加').click();
  }),
  write('POST /api/transcripts/window-input', 'chat-window', async (ctx) => {
    const input = ctx.page.getByRole('combobox', { name: 'プロンプトを入力…' });
    await input.fill('見本の発言');
    await input.press('Control+Enter');
  }),
  write('POST /api/transcripts/window-signal', 'chat-window', async (ctx) => {
    const line = { uuid: `ask-${Date.now()}`, type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'もう一度お願いします' } };
    fs.appendFileSync(ctx.seed.chat.filePath, `${JSON.stringify(line)}\n`);
    await button(ctx, '停止').click();
  }),
  write('POST /api/windows/:id/attachments', 'chat-window', async (ctx) => {
    const [chooser] = await Promise.all([ctx.page.waitForEvent('filechooser'), button(ctx, 'ファイルを添付').click()]);
    await chooser.setFiles({ name: 'parity.txt', mimeType: 'text/plain', buffer: Buffer.from('parity') });
  }),
  write('POST /api/windows/:id/capture-session', 'chat-window', async (ctx) => {
    await button(ctx, 'ウィンドウの状態').click();
    await button(ctx, 'セッションを取得').click();
  }),
  write('POST /api/windows/:id/respawn', 'sidebar-オブジェクト', async (ctx) => {
    await ctx.page.getByPlaceholder('タイトル・ID・ブランチで検索…').fill('parity-lost');
    await button(ctx, /^オフライン \d/).click();
    await ctx.page.locator('.row-hover').filter({ visible: true }).first().click({ button: 'right' });
    await item(ctx, '再起動').click();
    await confirm(ctx).catch(() => undefined);
  }),
  write('PUT /api/servers/:name/panes/:target/rename', 'sidebar-オブジェクト', rename('parity-chat', 'ペイン名を変更')),
  write('POST /api/browser/keepalive', 'workspace', async (ctx) => {
    await ctx.page.getByRole('button', { name: '新しく開く' }).first().click();
  }),
  write('POST /api/windows/:id/panes/:ordinal/send-keys', 'add-window', addAgentWindow),
  write('POST /api/windows/:id/launch-agent', 'add-window', addAgentWindow),
  write('POST /api/windows/:id/panes/:ordinal/zoom', 'm-sidebar-オブジェクト', async (ctx) => {
    await openSplit(ctx);
    await secondPane(ctx).click();
  }),
  write('POST /api/windows/:id/panes/:ordinal/unzoom', 'sidebar-オブジェクト', async (ctx) => {
    await ctx.page.getByPlaceholder('タイトル・ID・ブランチで検索…').fill('parity-split');
    await button(ctx, 'すべてのペインを表示').click();
  }),
  // A window the task does not have yet, taken in from what the server already runs.
  write('POST /api/tasks/:id/windows', 'task-open', async (ctx) => {
    await button(ctx, 'タブを開く').click();
    await item(ctx, /ウィンドウ/).click();
    const dialog = ctx.page.getByRole('dialog', { name: 'ウィンドウを追加' });
    await dialog.getByText('詳細: 既存ウィンドウをインポート').click();
    await dialog.getByRole('button', { name: '単一ウィンドウ' }).click();
    const select = dialog.locator('select', { has: ctx.page.locator('option', { hasText: 'parity-dead' }) });
    await select.selectOption(await select.locator('option', { hasText: 'parity-dead' }).first().getAttribute('value'));
    await dialog.getByRole('button', { name: '追加', exact: true }).click();
  }),
  write('POST /api/servers/:name/sessions/:session/windows/:window/panes', 'server-windows', async (ctx) => {
    await windowTree(ctx);
    // The first window of the list is one nobody registered.
    await ctx.page.getByText('分割', { exact: true }).filter({ visible: true }).first().click();
  }, WHOLE_LISTING),
  write('POST /api/servers/:name/mux/workspaces', 'server-windows', async (ctx) => {
    await windowTree(ctx);
    await ctx.page.getByText('セッション', { exact: true }).filter({ visible: true }).last().click();
    const dialog = ctx.page.getByRole('dialog').last();
    await dialog.getByRole('textbox').first().fill('parity-session');
    await dialog.getByRole('button', { name: /作成/ }).click();
  }, WHOLE_LISTING),
  write('POST /api/browser/close-group', 'sidebar-オブジェクト', async (ctx) => {
    await ctx.page.locator('.row-hover').filter({ hasText: 'parity.invalid' }).filter({ visible: true }).first().click({ button: 'right' });
    await item(ctx, 'グループを閉じる').click();
    await confirm(ctx).catch(() => undefined);
  }, { 'GET /api/browser/status': { running: true, clientCount: 0, pages: [{ id: 'p1', group: 'parity-group', clientCount: 0, url: 'https://parity.invalid/' }] } }),
  write('PUT /api/windows/:id/panes/:ordinal/rename', 'sidebar-オブジェクト', async (ctx) => {
    await expandSplit(ctx);
    ctx.page.once('dialog', (dialog) => void dialog.accept('parity-renamed'));
    await secondPane(ctx).click({ button: 'right' });
    await item(ctx, 'ペイン名を変更').click();
  }),
];
