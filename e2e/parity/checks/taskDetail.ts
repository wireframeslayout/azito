// タスク詳細 (P0826–P0873)
import { expect } from '@playwright/test';
import { openTask } from '../screens';
import { behavior, gone, presence, see, type Check, type Ctx } from '../types';

const button = ({ page }: Ctx, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const menuItem = ({ page }: Ctx, name: string | RegExp) => page.getByRole('menuitem', { name, exact: typeof name === 'string' });
const text = ({ page }: Ctx, value: string | RegExp) => page.getByText(value);

const headerMenu = async (ctx: Ctx) => { await button(ctx, 'その他の操作').click(); };
const windowList = async (ctx: Ctx) => { await button(ctx, 'ウィンドウ一覧').click(); };
/** The task's own window in the list that opens (the sidebar lists windows too, further up). */
const windowRow = (ctx: Ctx) => ctx.page.getByText(/W-1\b/).last();
const terminalShown = (ctx: Ctx) => see(ctx.page.getByRole('button', { name: '水平分割' }));
const openWindowTab = async (ctx: Ctx) => { await windowList(ctx); await windowRow(ctx).click(); await terminalShown(ctx); };
const phoneMenu = headerMenu;

export const taskDetailChecks: Check[] = [
  behavior('P0826', 'task-review', async (ctx) => {
    await button(ctx, 'サマリー').click();
    for (const value of [/実装しました/, /318/, /6,?800|6\.8k/i]) await see(text(ctx, value));
  }),
  presence('P0827', 'task-nounit', async (ctx) => {
    await button(ctx, 'Unit').click();
    await see(ctx.page.getByRole('combobox'));
    await see(text(ctx, 'PR作成をスキップ'));
    await see(button(ctx, '割り当てて実行'));
  }),
  behavior('P0828', 'task-running', openWindowTab),
  behavior('P0829', 'task-running', async (ctx) => {
    await windowList(ctx);
    await windowRow(ctx).click({ button: 'right' });
    await see(ctx.page.getByRole('menu'));
  }),
  behavior('P0830', 'task-running', async (ctx) => {
    await windowList(ctx);
    await button(ctx, /ウィンドウを追加/).click();
    await see(ctx.page.getByRole('dialog'));
  }),
  behavior('P0831', 'task-review', async (ctx) => {
    const openers = ctx.page.getByRole('button', { name: 'タブを開く' });
    await expect(openers).toHaveCount(1);
    await button(ctx, '右に分割').last().click();
    await expect(openers).toHaveCount(2);
    await openTask(ctx, 'review');
    await expect(openers).toHaveCount(2);
  }),
  behavior('P0832', 'task-review', async (ctx) => { await see(ctx.page.getByRole('heading', { name: '見本の説明' })); }),
  presence('P0833', 'task-review', async (ctx) => {
    await see(button(ctx, '戻る'));
    await see(text(ctx, /#\d+/));
    await see(text(ctx, ctx.seed.tasks.review.title));
  }),
  presence('P0834', 'task-open', async (ctx) => {
    await see(button(ctx, '実行'));
    await openTask(ctx, 'running');
    await see(button(ctx, '停止'));
  }),
  behavior('P0835', 'task-review', async (ctx) => {
    await headerMenu(ctx);
    await menuItem(ctx, '編集').click();
    await see(ctx.page.locator(`input[value="${ctx.seed.tasks.review.title}"]`));
  }),
  behavior('P0836', 'task-review', async (ctx) => {
    await headerMenu(ctx);
    await menuItem(ctx, 'アーカイブ').click();
    await see(ctx.page.getByRole('dialog').or(ctx.page.getByRole('alertdialog')));
  }),
  behavior('P0837', 'task-review', async (ctx) => {
    await headerMenu(ctx);
    await menuItem(ctx, '削除').click();
    await see(ctx.page.getByRole('dialog').or(ctx.page.getByRole('alertdialog')));
  }),
  presence('P0838', 'm-task-review', async (ctx) => {
    await see(text(ctx, ctx.seed.tasks.review.title));
    await see(button(ctx, 'その他の操作'));
  }),
  behavior('P0839', 'task-review', async (ctx) => {
    await see(ctx.page.getByRole('listitem').filter({ hasText: '1 つ目' }));
    await see(text(ctx, /Unit: 見本 Unit/));
  }),
  presence('P0840', 'task-plan', async (ctx) => {
    await see(ctx.page.getByRole('heading', { name: '見本の計画' }));
    await see(ctx.page.getByRole('textbox', { name: /Ctrl\+Enter/ }));
    for (const name of ['却下', '再計画', '承認']) await see(button(ctx, name));
  }),
  presence('P0841', 'task-question', async (ctx) => {
    await expect(ctx.page.getByRole('combobox').first()).toHaveValue('1');
    await see(ctx.page.getByPlaceholder('回答を入力...'));
    await see(ctx.page.getByPlaceholder('追加の指示や補足があれば入力...'));
    await see(button(ctx, '回答を送信'));
  }),
  presence('P0842', 'task-approval', async (ctx) => {
    const region = ctx.page.getByRole('region', { name: '実行承認が必要です' });
    for (const value of ['Unit', 'サーバー', '作業ディレクトリ', 'ブランチ', 'フェーズ', '渡されるシークレット']) await see(region.getByText(value));
    await see(button(ctx, '承認'));
    await see(button(ctx, '拒否'));
  }),
  behavior('P0845', 'task-review', async (ctx) => {
    const { id } = await ctx.harness.api<{ id: number }>('/tasks', { method: 'POST', body: JSON.stringify({ project_id: ctx.seed.projectId, title: '見本 消えるタスク' }) });
    await openTask(ctx, 'review');
    await ctx.page.getByRole('treeitem', { name: '見本 消えるタスク' }).click();
    await ctx.harness.api(`/tasks/${id}`, { method: 'DELETE' });
    // The tab is remembered: loaded again, it asks for a task that is gone.
    await ctx.page.reload();
    await see(text(ctx, /見つかりません/));
  }),
  behavior('P0849', 'task-review', async (ctx) => {
    await button(ctx, 'Git').click({ button: 'right' });
    await menuItem(ctx, 'タブを閉じる').click();
    await gone(button(ctx, 'Git'));
  }),
  behavior('P0850', 'task-review', async (ctx) => {
    await button(ctx, 'Git').click({ button: 'right' });
    await see(menuItem(ctx, '下に分割して表示'));
    await menuItem(ctx, '右に分割して表示').click();
    await expect(ctx.page.getByRole('button', { name: 'タブを開く' })).toHaveCount(2);
  }),
  behavior('P0851', 'task-running', async (ctx) => {
    await openWindowTab(ctx);
    await button(ctx, /· W-1$/).click({ button: 'right' });
    await see(menuItem(ctx, 'タブを閉じる'));
    await see(menuItem(ctx, /ウィンドウを削除|名前を変更|再起動/));
  }),
  presence('P0847', 'task-running', async (ctx) => {
    await openWindowTab(ctx);
    await see(button(ctx, /· W-1$/).locator('svg'));
  }),
  behavior('P0852', 'task-review', async (ctx) => {
    await button(ctx, 'Git').click({ button: 'right' });
    await menuItem(ctx, 'タブを閉じる').click();
    await button(ctx, 'タブを開く').click();
    await see(menuItem(ctx, 'ウィンドウを追加'));
    await see(menuItem(ctx, 'ブラウザ'));
    await menuItem(ctx, /Git/).click();
    await see(button(ctx, 'Git'));
  }),
  behavior('P0853', 'task-review', async (ctx) => {
    const openers = ctx.page.getByRole('button', { name: 'タブを開く' });
    await button(ctx, '下に分割').last().click();
    await expect(openers).toHaveCount(2);
    await button(ctx, /このペインを閉じる|このペインを統合/).last().click();
    await expect(openers).toHaveCount(1);
  }),
  behavior('P0854', 'task-running', async (ctx) => {
    await button(ctx, 'ウィンドウ一覧').focus();
    await ctx.page.keyboard.press('Enter');
    await see(windowRow(ctx));
  }),
  behavior('P0857', 'm-task', async (ctx) => {
    // A task opened for the first time on a phone shows its window (terminal or chat) first, not the description.
    await see(button(ctx, 'ウィンドウの状態'));
    await see(ctx.page.getByRole('tablist', { name: '表示モード' }));
    await gone(ctx.page.getByRole('heading', { name: '見本の説明' }));
  }),
  behavior('P0859', 'm-task', async (ctx) => {
    await button(ctx, 'ウィンドウ一覧').click();
    await see(text(ctx, /parity-task-window|W-1/));
  }),
  presence('P0861', 'm-task', async (ctx) => { await see(button(ctx, 'ウィンドウを追加')); }),
  behavior('P0858', 'm-task', async (ctx) => {
    for (const name of ['端末', 'チャット', '端末']) {
      await ctx.page.getByRole('tab', { name }).click();
      await expect(ctx.page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
    }
  }),
  presence('P0862', 'm-task-review', async (ctx) => {
    await see(button(ctx, '編集'));
    await see(button(ctx, 'タブを開く'));
  }),
  presence('P0865', 'task-running', async (ctx) => {
    await windowList(ctx);
    await windowRow(ctx).click({ button: 'right' });
    await menuItem(ctx, /削除/).click();
    await see(ctx.page.getByRole('heading', { name: 'ウィンドウを削除' }));
  }),
  presence('P0867', 'task-review', async (ctx) => {
    await button(ctx, 'Unit').click();
    for (const phase of ['planning', 'implementing', 'reviewing', 'testing', 'pushing']) await see(text(ctx, phase));
  }),
  behavior('P0868', 'm-task-review', async (ctx) => {
    await phoneMenu(ctx);
    const sheet = ctx.page.getByRole('dialog', { name: 'タスク操作' });
    await see(sheet.getByRole('button', { name: /レビュー/ }));
    await expect(sheet.getByRole('button', { name: '実行', exact: true })).toBeDisabled();
    await expect(sheet.getByRole('button', { name: '停止', exact: true })).toBeDisabled();
  }),
  presence('P0869', 'm-task', async (ctx) => {
    await phoneMenu(ctx);
    const sheet = ctx.page.getByRole('dialog', { name: 'タスク操作' });
    await see(sheet.getByRole('button', { name: /現在表示中/ }));
    await see(sheet.getByRole('button', { name: 'ウィンドウを削除', exact: true }));
  }),
  presence('P0870', 'm-task', async (ctx) => {
    await phoneMenu(ctx);
    const sheet = ctx.page.getByRole('dialog', { name: 'タスク操作' });
    for (const name of ['ウィンドウ', 'ブラウザ']) await see(sheet.getByRole('button', { name, exact: true }));
  }),
  behavior('P0871', 'm-task-review', async (ctx) => {
    await phoneMenu(ctx);
    const sheet = ctx.page.getByRole('dialog', { name: 'タスク操作' });
    for (const name of [/説明/, /Unit・実行情報/, /コミット/, /差分/]) await see(sheet.getByRole('button', { name }));
    await sheet.getByRole('button', { name: /Unit・実行情報/ }).click();
    await see(text(ctx, 'implementing'));
  }),
  behavior('P0872', 'm-task-review', async (ctx) => {
    await phoneMenu(ctx);
    await button(ctx, /その他の操作 編集/).click();
    for (const name of [/タスクを編集/, /ピン/, /タブを閉じる/, /アーカイブ/, /タスクを削除/]) await see(button(ctx, name));
  }),
  presence('P0873', 'task-running', async (ctx) => {
    await openWindowTab(ctx);
    await see(text(ctx, /タスク実行/));
  }),
];
