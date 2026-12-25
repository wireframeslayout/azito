// サーバー (P0917–P0972, P0979–P0989)
import { expect } from '@playwright/test';
import { behavior, presence, see, type Check, type Ctx } from '../types';

const button = ({ page }: Ctx, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const text = ({ page }: Ctx, value: string | RegExp) => page.getByText(value);
const heading = ({ page }: Ctx, name: string) => page.getByRole('heading', { name, exact: true });
const addDialog = async (ctx: Ctx) => {
  await button(ctx, 'サーバーを追加').click();
  const dialog = ctx.page.getByRole('dialog', { name: 'サーバーを追加' });
  await see(dialog);
  return dialog;
};

export const serverChecks: Check[] = [
  behavior('P0917', 'server-list', async (ctx) => {
    await expect(ctx.page).toHaveURL(/\/servers$/);
    await see(heading(ctx, 'Servers'));
  }),
  presence('P0918', 'server-list', async (ctx) => {
    await see(text(ctx, /稼働 1/));
    await see(text(ctx, /オフライン 1/));
  }),
  presence('P0919', 'server-list', async (ctx) => { await see(button(ctx, '全体再チェック')); }),
  behavior('P0920', 'server-list', async (ctx) => { await addDialog(ctx); }),
  behavior('P0921', 'server-list', async (ctx) => {
    await button(ctx, /offline-agent/).click();
    await expect(ctx.page).toHaveURL(/\/servers\/offline-agent/);
  }),
  presence('P0922', 'server-list', async (ctx) => {
    await see(text(ctx, /切断中/));
    await see(text(ctx, /稼働中/));
  }),
  presence('P0923', 'server-list', async (ctx) => {
    for (const value of [/offline-agent/, /agent/, /127\.0\.0\.1:1/]) await see(button(ctx, /offline-agent/).filter({ hasText: value }));
  }),
  behavior('P0925', 'm-server-list', async (ctx) => {
    await button(ctx, /offline-agent/).click();
    await expect(ctx.page).toHaveURL(/\/servers\/offline-agent/);
  }),
  behavior('P0928', 'server-setup', async (ctx) => {
    await see(heading(ctx, 'セットアップ'));
    await button(ctx, /Servers 一覧/).click();
    await expect(ctx.page).toHaveURL(/\/servers$/);
  }),
  behavior('P0929', 'server-overview', async (ctx) => {
    for (const [name, title] of [['セットアップ', 'セットアップ'], ['危険な操作', '危険な操作'], ['概要', '概要']] as const) {
      await button(ctx, new RegExp(`${name}$`)).click();
      await see(heading(ctx, title));
    }
    await see(button(ctx, /ウィンドウ$/));
  }),
  behavior('P0930', 'server-setup', async (ctx) => {
    await ctx.page.getByRole('combobox', { name: 'サーバー選択' }).selectOption('offline-agent');
    await expect(ctx.page).toHaveURL(/\/servers\/offline-agent\/setup/);
  }),
  behavior('P0931', 'm-server', async (ctx) => {
    await see(button(ctx, /概要.*稼働中/));
    await see(button(ctx, /セットアップ.*(導入済|未導入)/));
    await button(ctx, /セットアップ/).click();
    await see(text(ctx, /\d \/ \d 完了/));
  }),
  behavior('P0932', 'm-server', async (ctx) => {
    await ctx.page.getByRole('combobox', { name: 'サーバー選択' }).selectOption('offline-agent');
    await expect(ctx.page).toHaveURL(/\/servers\/offline-agent/);
  }),
  behavior('P0934', 'server-overview', async (ctx) => {
    await button(ctx, /編集/).click();
    await see(ctx.page.getByRole('dialog'));
  }),
  presence('P0939', 'server-overview', async (ctx) => {
    await see(text(ctx, /稼働中 —/));
    await ctx.page.goto(`${ctx.harness.baseUrl}/servers/offline-agent`);
    await see(text(ctx, /接続できません/));
  }),
  presence('P0940', 'server-offline', async (ctx) => { await see(text(ctx, /Agent unreachable|到達できません|接続できません.*agent/)); }),
  presence('P0941', 'server-offline', async (ctx) => { await see(button(ctx, /再接続/)); }),
  behavior('P0942', 'server-offline', async (ctx) => {
    await button(ctx, /編集/).click();
    await see(ctx.page.getByRole('dialog'));
  }),
  presence('P0948', 'server-overview', async (ctx) => {
    await expect(ctx.page.getByRole('meter')).toHaveCount(3);
    for (const label of ['MEM', 'CPU', 'DISK']) await see(text(ctx, label));
    await expect(ctx.page.getByText(/\d+%/).first()).toBeVisible({ timeout: 15_000 });
  }),
  presence('P0949', 'server-offline', async (ctx) => {
    for (const term of ['種別', 'ホスト', 'OS', '認証トークン']) await see(ctx.page.getByRole('term').filter({ hasText: term }));
  }),
  presence('P0950', 'server-overview', async (ctx) => {
    await see(ctx.page.getByRole('term').filter({ hasText: '隔離' }));
    await see(text(ctx, /対象外/));
  }),
  presence('P0951', 'server-overview', async (ctx) => {
    for (const term of ['既定のターミナル方式', 'tmux の実行ファイル', 'ブラウザ実行対応', 'セッション']) await see(ctx.page.getByRole('term').filter({ hasText: term }));
  }),
  behavior('P0952', 'server-setup', async (ctx) => {
    await see(ctx.page.getByRole('meter', { name: 'セットアップ進捗' }));
    await button(ctx, /再チェック/).click();
    await see(text(ctx, /\d \/ \d 完了/));
  }),
  presence('P0953', 'server-setup', async (ctx) => {
    for (const value of [/導入済み/, /未導入/, /任意/, /基盤/, /tmux 3/]) await see(text(ctx, value));
  }),
  presence('P0954', 'server-offline-setup', async (ctx) => { await see(text(ctx, /到達できないため/)); }),
  behavior('P0958', 'server-setup', async (ctx) => {
    await button(ctx, '設定適用').click();
    await expect(ctx.page.getByRole('alert').or(ctx.page.getByRole('status')).filter({ hasText: /適用|設定/ }).first()).toBeVisible({ timeout: 10_000 });
  }),
  presence('P0959', 'server-setup', async (ctx) => { await see(text(ctx, /misao に接続できません/)); }),
  presence('P0965', 'server-setup', async (ctx) => {
    await see(text(ctx, /ブラウザランタイム/));
    await see(button(ctx, /インストール/));
  }),
  presence('P0969', 'server-setup', async (ctx) => { await see(text(ctx, /misao/)); }),
  presence('P0971', 'server-setup', async (ctx) => { await see(text(ctx, /ソース版のハブ/)); }),
  behavior('P0981', 'server-list', async (ctx) => {
    const dialog = await addDialog(ctx);
    await see(dialog.getByRole('textbox', { name: /dev-server/ }));
    await see(dialog.getByRole('textbox', { name: /hostname/ }));
    await dialog.getByText('エージェントを自動インストール', { exact: true }).click();
    await see(dialog.getByText(/ポート/));
    await see(dialog.getByText(/トークン/));
  }),
  behavior('P0984', 'server-danger', async (ctx) => {
    await button(ctx, '削除').click();
    const confirm = ctx.page.getByRole('group', { name: 'サーバーを削除' });
    await see(confirm.getByRole('button', { name: '確認' }));
    await confirm.getByRole('button', { name: 'キャンセル' }).click();
  }),
];
