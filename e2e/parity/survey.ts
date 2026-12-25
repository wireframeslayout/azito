// Every screen of the earlier version, wide and narrow, for the comparison of what is on it and what it asks the hub.
// A screen or a menu new in the current version is not listed: only what went or changed matters here.
import type { Ctx, Screen } from './types';
import { openChat, openTask, PHONE } from './screens';

const SETTINGS = ['appearance', 'keyboard', 'providers', 'storage', 'resources', 'notifications', 'security', 'system'];
const SIDEBAR = ['オブジェクト', 'タスク', 'ファイル', 'リポジトリ', 'ストレージ', 'プロジェクト設定'];

type Open = (ctx: Ctx) => Promise<void>;

const route = (path: (ctx: Ctx) => string): Open => async ({ page, harness, seed }) => {
  await page.goto(`${harness.baseUrl}${path({ page, harness, seed })}`);
  await page.locator('#root > *').first().waitFor();
};

const workspace: Open = route(({ seed }) => `/workspace/${seed.projectId}`);

/** A part of the workspace's sidebar; on a phone the parts are behind the menu. */
const sidebar = (name: string): { pc: Open; mobile: Open } => ({
  pc: async (ctx) => {
    await workspace(ctx);
    await ctx.page.getByRole('navigation', { name: 'ローカルメニュー' }).getByRole('button', { name, exact: true }).click();
  },
  mobile: async (ctx) => {
    await workspace(ctx);
    await ctx.page.getByRole('button', { name: 'メニュー' }).click();
    await ctx.page.getByRole('dialog', { name: 'ナビゲーションメニュー' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  },
});

/** After `open`: a button pressed, or a context menu asked for. */
const then = (open: Open, act: (ctx: Ctx) => Promise<void>): Open => async (ctx) => {
  await open(ctx);
  await act(ctx);
};

const click = (name: string | RegExp) => async ({ page }: Ctx) => {
  await page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true }).first().click();
};

const routes: Record<string, Open> = {
  home: route(() => '/'),
  workspace,
  projects: route(() => '/projects'),
  'project-new': route(() => '/projects/new'),
  project: route(({ seed }) => `/projects/${seed.projectId}`),
  units: route(() => '/units'),
  'unit-new': route(() => '/units/new'),
  unit: route(({ seed }) => `/units/${seed.unitId}`),
  'unit-edit': route(({ seed }) => `/units/${seed.unitId}/edit`),
  sidekicks: route(() => '/sidekicks'),
  'sidekick-new': route(() => '/sidekicks/new'),
  'sidekick-edit': route(() => '/sidekicks/planning-default/edit'),
  servers: route(() => '/servers'),
  'server-add': then(route(() => '/servers'), click('サーバーを追加')),
  ...Object.fromEntries(['', '/setup', '/windows', '/danger'].map((section) => [`server${section.replace('/', '-')}`, route(() => `/servers/local${section}`)])),
  'server-offline': route(() => '/servers/offline-agent'),
  ...Object.fromEntries(SETTINGS.map((id) => [`settings-${id}`, route(() => `/settings/${id}`)])),
};

const pcOnly: Record<string, Open> = {
  ...Object.fromEntries(SIDEBAR.map((name) => [`sidebar-${name}`, sidebar(name).pc])),
  notifications: then(workspace, click('通知')),
  'project-menu': then(workspace, click('プロジェクトメニュー')),
  search: then(workspace, click('検索')),
  'add-window': then(workspace, click('ウィンドウを追加')),
  'task-new': then(sidebar('タスク').pc, click('新規タスク')),
  'task-context': then(sidebar('タスク').pc, async ({ page, seed }) => {
    await page.getByRole('treeitem', { name: seed.tasks.open.title }).click({ button: 'right' });
  }),
  'task-tab-context': then((ctx) => openTask(ctx, 'review'), async ({ page }) => {
    await page.getByRole('button', { name: 'Git', exact: true }).click({ button: 'right' });
  }),
  'object-context': then(sidebar('オブジェクト').pc, async ({ page }) => {
    await page.locator('.row-hover').first().click({ button: 'right' });
  }),
  'chat-window': openChat,
  ...Object.fromEntries((['open', 'nounit', 'running', 'plan', 'question', 'approval', 'review'] as const).map((kind) => [`task-${kind}`, (ctx: Ctx) => openTask(ctx, kind)])),
};

const mobileOnly: Record<string, Open> = {
  ...Object.fromEntries(SIDEBAR.map((name) => [`sidebar-${name}`, sidebar(name).mobile])),
  menu: then(workspace, click('メニュー')),
  tabs: then(workspace, click(/タブ一覧を開く/)),
};

const screen = (viewport: Screen['viewport'], open: Open): Screen => ({
  viewport,
  open: async (ctx) => {
    if (viewport === 'mobile') await ctx.page.setViewportSize(PHONE);
    await open(ctx);
  },
});

export const survey: Record<string, Screen> = {
  ...Object.fromEntries(Object.entries({ ...routes, ...pcOnly }).map(([name, open]) => [name, screen('pc', open)])),
  ...Object.fromEntries(Object.entries({ ...routes, ...mobileOnly }).map(([name, open]) => [`m-${name}`, screen('mobile', open)])),
};
