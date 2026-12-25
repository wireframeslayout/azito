// 設定・通知・更新・プロバイダー
import { write, type Write } from '../types';
import { box, button, confirm } from './common';

/** An update on offer, as a release install reports it (a source checkout never does). */
const UPDATE_AVAILABLE = {
  status: 'update-available', currentVersion: 'v0.0.1', currentCommit: 'parity', latestVersion: 'v9.9.9', latestCommit: 'parity2', latestDate: null,
  commits: [], commitsBehind: 0, repo: null, deployMode: 'systemd', runningTasks: 0, disabledReason: null, channel: 'stable', missingAsset: null,
  diagnosticsEnabled: false,
};

export const settingsWrites: Write[] = [
  write('POST /api/providers', 'settings-providers', async (ctx) => {
    await box(ctx, 'e.g. openai, anthropic').fill('parity-provider');
    await box(ctx, 'e.g. OpenAI').fill('Parity');
    await button(ctx, 'プロバイダーを追加').click();
  }),
  write('POST /api/providers/:id/test', 'settings-providers', async (ctx) => { await button(ctx, 'Test').click(); }),
  write('DELETE /api/providers/:id', 'settings-providers', async (ctx) => {
    await button(ctx, '削除').click();
    await confirm(ctx).catch(() => undefined);
  }),
  write('PUT /api/storage/settings', 'settings-storage', async (ctx) => {
    await box(ctx, 'http://localhost:9000').fill('http://storage.invalid:9000');
    await button(ctx, '保存').click();
  }),
  write('PUT /api/files/upload-settings', 'settings-storage', async (ctx) => {
    await ctx.page.getByRole('spinbutton', { name: /1 件の上限/ }).fill('50');
    await button(ctx, '上限を保存').click();
  }),
  write('PUT /api/settings/resource-guard', 'settings-resources', async (ctx) => {
    await ctx.page.getByRole('spinbutton').first().fill('11');
    await button(ctx, '保存').click();
  }),
  write('POST /api/system/update', 'settings-system', async (ctx) => {
    await button(ctx, '更新して再起動').click();
    await confirm(ctx).catch(() => undefined);
  }, { 'GET /api/system/update/status': UPDATE_AVAILABLE }),
  write('PUT /api/system/update/channel', 'settings-system', async (ctx) => {
    await ctx.page.locator('label.toggle').filter({ visible: true }).first().click();
  }, { 'GET /api/system/update/status': UPDATE_AVAILABLE }),
];
