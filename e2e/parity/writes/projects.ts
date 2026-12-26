// プロジェクト・Unit・Sidekick・タスク
import { write, type Ctx, type Write } from '../types';
import { box, button, confirm } from './common';
import { openTask } from '../screens';

/** A part of the project's settings, chosen in the sidebar. */
const section = async ({ page }: Ctx, name: string) => {
  await page.getByText(name, { exact: true }).filter({ visible: true }).last().click();
  await page.getByRole('heading', { name, level: 2 }).waitFor();
};

/** The new-project wizard, filled up to where the code's place is chosen. */
const toCodeStep = async (ctx: Ctx) => {
  await box(ctx, 'プロジェクト名').fill('parity-two');
  await box(ctx, 'project-slug').fill('parity-two');
  await button(ctx, '次へ').click();
  await button(ctx, '次へ').click();
};

export const projectWrites: Write[] = [
  write('POST /api/units', 'unit-new', async (ctx) => {
    await box(ctx, '例: backend-dev').fill('parity-unit');
    await button(ctx, '作成').click();
  }),
  write('PUT /api/units/:id', 'unit-edit', async (ctx) => {
    await box(ctx, '例: backend-dev').fill('parity-unit-renamed');
    await button(ctx, '保存').click();
  }),
  write('DELETE /api/units/:id', 'unit-edit', async (ctx) => {
    await button(ctx, 'Unitを削除').click();
    await confirm(ctx);
  }),
  write('POST /api/sidekicks', 'sidekick-new', async (ctx) => {
    await box(ctx, '例: robin').fill('parity-new');
    await box(ctx, 'このSidekickが行うこと').fill('見本の説明');
    await button(ctx, '作成').click();
  }),
  write('PUT /api/sidekicks/:name', 'sidekick-edit', async (ctx) => {
    await box(ctx, 'このSidekickが行うこと').fill('見本の説明を直す');
    await button(ctx, '保存').click();
    // A built-in one is copied first, after asking.
    await confirm(ctx);
  }),
  write('DELETE /api/sidekicks/:name', 'sidekick-edit', async (ctx) => {
    await ctx.page.goto(`${ctx.harness.baseUrl}/sidekicks/parity-skill/edit`);
    await button(ctx, /削除/).click();
    await confirm(ctx);
  }),
  write('POST /api/projects', 'project-new', async (ctx) => {
    await box(ctx, 'プロジェクト名').fill('parity-two');
    await box(ctx, 'project-slug').fill('parity-two');
    for (let step = 0; step < 3; step++) await button(ctx, '次へ').click();
    await button(ctx, '作成').click();
  }),
  write('PUT /api/projects/:id', 'sidebar-プロジェクト設定', async (ctx) => {
    await box(ctx, 'プロジェクトの説明...').fill('見本の説明');
    await button(ctx, '保存').click();
  }),
  write('POST /api/tasks', 'task-new', async (ctx) => {
    await box(ctx, '実行する作業内容').fill('見本の新しいタスク');
    await box(ctx, '操作の詳細な指示...').fill('説明の文');
    await button(ctx, 'タスクを作成').click();
  }),
  write('PUT /api/tasks/:id', 'task-open', async (ctx) => {
    await button(ctx, 'その他の操作').click();
    await ctx.page.getByRole('menuitem', { name: '編集' }).click();
    await ctx.page.locator(`input[value="${ctx.seed.tasks.open.title}"]`).fill('見本 直したタスク');
    await button(ctx, '変更を保存').click();
  }),
  write('DELETE /api/tasks/:id', 'task-open', async (ctx) => {
    await button(ctx, 'その他の操作').click();
    await ctx.page.getByRole('menuitem', { name: '削除' }).click();
    await confirm(ctx);
  }),
  write('POST /api/tasks/:id/archive', 'task-open', async (ctx) => {
    await button(ctx, 'その他の操作').click();
    await ctx.page.getByRole('menuitem', { name: 'アーカイブ' }).click();
    await confirm(ctx);
  }),
  write('POST /api/tasks/:id/restore', 'task-open', async (ctx) => {
    await openTask(ctx, 'review');
    await ctx.page.goto(`${ctx.harness.baseUrl}/workspace/${ctx.seed.projectId}`);
    await button(ctx, 'タスク').click();
    await button(ctx, 'すべてのタスク').click();
    await ctx.page.getByText(/アーカイブ/).filter({ visible: true }).first().click();
    await ctx.page.getByText(ctx.seed.tasks.archived.title).filter({ visible: true }).first().click();
    await button(ctx, 'その他の操作').click();
    await ctx.page.getByRole('menuitem', { name: /復元/ }).click();
  }),
  write('POST /api/tasks/:id/answer', 'task-question', async (ctx) => { await button(ctx, '回答を送信').click(); }),
  write('POST /api/tasks/:id/approve-execution', 'task-approval', async (ctx) => { await button(ctx, '承認').click(); }),
  write('POST /api/units/:id/approve-plan', 'task-plan', async (ctx) => { await button(ctx, '承認').click(); }),
  write('POST /api/units/:id/execute', 'task-open', async (ctx) => {
    await button(ctx, '実行').click();
    await confirm(ctx);
  }),
  write('POST /api/units/:id/stop', 'task-running', async (ctx) => { await button(ctx, '停止').click(); }),
  write('POST /api/units/:id/follow-up', 'task-review', async (ctx) => {
    await button(ctx, 'Unit').click();
    await box(ctx, 'フォローアップコメント...').fill('もう一度お願いします');
    await button(ctx, '送信').click();
  }),
  write('POST /api/projects/:id/secrets', 'sidebar-プロジェクト設定', async (ctx) => {
    await section(ctx, 'シークレット');
    await box(ctx, 'MY_SECRET_KEY').fill('PARITY_NEW');
    await ctx.page.getByPlaceholder('••••••••').fill('not-a-secret');
    await button(ctx, '追加').click();
  }),
  write('DELETE /api/projects/:id/secrets/:name', 'sidebar-プロジェクト設定', async (ctx) => {
    await section(ctx, 'シークレット');
    await button(ctx, /「PARITY_SECRET」を削除/).click();
    await confirm(ctx);
  }),
  write('DELETE /api/projects/:id/repositories/:rid', 'sidebar-プロジェクト設定', async (ctx) => {
    await section(ctx, 'リポジトリ');
    await button(ctx, '削除').click();
    await confirm(ctx);
  }),
  write('POST /api/projects/:id/repositories', 'sidebar-プロジェクト設定', async (ctx) => {
    await section(ctx, 'リポジトリ');
    await button(ctx, '+ 追加').click();
    const dialog = ctx.page.getByRole('dialog').last();
    const url = dialog.getByRole('combobox', { name: 'リポジトリURL' });
    // Typed key by key: the field takes what is typed, not a value set at once.
    await url.pressSequentially('https://git.invalid/example/second.git');
    await url.press('Tab');
    await dialog.getByRole('combobox').nth(1).selectOption({ label: 'その他' });
    await dialog.getByRole('button', { name: /追加|保存/ }).last().click();
  }),
  write('PUT /api/projects/:id/servers/:serverName', 'sidebar-プロジェクト設定', async (ctx) => {
    await section(ctx, 'サーバー環境');
    await button(ctx, '編集').click();
    await ctx.page.getByRole('dialog').last().getByRole('button', { name: /保存|更新/ }).click();
  }),
  write('DELETE /api/projects/:id/servers/:serverName', 'sidebar-プロジェクト設定', async (ctx) => {
    await section(ctx, 'サーバー環境');
    await button(ctx, '削除').click();
    await confirm(ctx);
  }),
  write('DELETE /api/projects/:id', 'sidebar-プロジェクト設定', async (ctx) => {
    await section(ctx, '危険な操作');
    await button(ctx, 'プロジェクトを削除').click();
    await confirm(ctx);
  }),
  write('POST /api/tasks/:id/retry', 'task-open', async (ctx) => {
    await openTask(ctx, 'failed');
    await button(ctx, 'Unit').click();
    await button(ctx, 'タスクをリトライ').click();
  }),
  write('POST /api/projects/:id/repositories/bulk', 'sidebar-プロジェクト設定', async (ctx) => {
    await section(ctx, 'リポジトリ');
    await button(ctx, '検出').click();
    const dialog = ctx.page.getByRole('dialog').last();
    await dialog.getByRole('checkbox').last().check({ force: true });
    await dialog.getByRole('button', { name: /登録|追加/ }).last().click();
  }, {
    'GET /api/projects/:id/servers/:serverName/discover-repositories': {
      repositories: [{ relativePath: '.', absolutePath: '/invalid/parity', remotes: [{ name: 'origin', url: 'https://git.invalid/example/found.git', provider: 'other', owner: null, repoName: null, alreadyRegistered: false }] }],
    },
  }),
  write('POST /api/projects/:id/servers/:serverName/clone-local', 'project-new', async (ctx) => {
    await toCodeStep(ctx);
    await ctx.page.getByText('リポジトリをクローンする').click();
    const url = ctx.page.getByRole('combobox', { name: 'リポジトリURL' }).or(ctx.page.getByPlaceholder(/github\.com/)).first();
    await url.pressSequentially('https://git.invalid/example/clone.git');
    await url.press('Tab');
    const target = ctx.page.getByPlaceholder('/path/to/target');
    await target.fill(`${ctx.seed.repo}-clone`);
    await target.press('Tab');
    await button(ctx, '次へ').click();
    await button(ctx, '作成').click();
  }, { 'POST /api/projects': { ok: true, id: 9999 }, 'POST /api/projects/:id/repositories': { ok: true, id: 9999 } }),
  write('POST /api/servers/:name/directories', 'project-new', async (ctx) => {
    await toCodeStep(ctx);
    await ctx.page.getByText('既存のディレクトリを使う').click();
    await ctx.page.getByRole('textbox').filter({ visible: true }).last().fill(`${ctx.seed.repo}/parity-new-dir`);
    await button(ctx, '次へ').click();
    await button(ctx, '作成').click();
  }, { 'POST /api/projects': { ok: true, id: 9999 } }),
];
