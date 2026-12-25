// サーバー
import { write, type Write } from '../types';
import { box, button, confirm } from './common';

export const serverWrites: Write[] = [
  write('POST /api/servers', 'server-add', async (ctx) => {
    const dialog = ctx.page.getByRole('dialog', { name: 'サーバーを追加' });
    await dialog.getByText('エージェントを自動インストール', { exact: true }).click();
    await dialog.getByRole('textbox', { name: /dev-server/ }).fill('parity-added');
    const boxes = dialog.getByRole('textbox');
    for (let i = 1; i < await boxes.count(); i++) await boxes.nth(i).fill(i === 1 ? '127.0.0.1' : 'parity-token');
    for (const port of await dialog.getByRole('spinbutton').all()) await port.fill('1');
    await dialog.getByRole('button', { name: '追加' }).click();
  }),
  write('PUT /api/servers/:name', 'server-offline', async (ctx) => {
    await button(ctx, /編集/).click();
    await ctx.page.getByRole('dialog').getByRole('button', { name: /保存|更新/ }).click();
  }),
  write('DELETE /api/servers/:name', 'server-offline', async (ctx) => {
    await button(ctx, /危険な操作/).click();
    await button(ctx, /^(削除|サーバーを削除)$/).click();
    await confirm(ctx);
  }),
  write('POST /api/servers/:name/apply-tmux-config', 'server-setup', async (ctx) => { await button(ctx, '設定適用').click(); }),
  write('POST /api/servers/:name/harness/install', 'server-setup', async (ctx) => {
    await button(ctx, 'インストール').click();
    await confirm(ctx).catch(() => undefined);
  }),
  write('POST /api/servers/:name/install-browser-runtime', 'server-setup', async (ctx) => {
    await ctx.page.getByRole('button', { name: /^(インストール|再インストール)$/ }).filter({ visible: true }).last().click();
    await confirm(ctx).catch(() => undefined);
  }),
];
