// ウィンドウ・ペイン
import fs from 'node:fs';
import type { Locator } from '@playwright/test';
import { write, type Write, type Ctx } from '../types';
import { box, button, confirm, item } from './common';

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
    await box(ctx, 'プロンプトを入力…').fill('見本の発言');
    await box(ctx, 'プロンプトを入力…').press('Control+Enter');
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
];
