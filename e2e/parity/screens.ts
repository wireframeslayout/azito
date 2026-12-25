import type { Page } from '@playwright/test';
import type { Ctx, Screen } from './types';
import type { TaskKind } from './seed';

export const PHONE = { width: 390, height: 844 };

export async function openTask({ page, harness, seed }: Ctx, kind: TaskKind): Promise<void> {
  await page.goto(`${harness.baseUrl}/workspace/${seed.projectId}`);
  await page.getByRole('button', { name: 'タスク', exact: true }).click();
  await page.getByRole('treeitem', { name: seed.tasks[kind].title }).click();
  await page.getByRole('button', { name: '説明', exact: true }).first().waitFor();
}

/** Narrow from the start: a task opened for the first time on a phone. */
export async function openTaskOnPhone({ page, harness, seed }: Ctx, kind: TaskKind): Promise<void> {
  await page.setViewportSize(PHONE);
  await page.goto(`${harness.baseUrl}/workspace/${seed.projectId}`);
  await page.getByRole('button', { name: 'メニュー' }).click();
  await page.getByRole('dialog', { name: 'ナビゲーションメニュー' }).getByRole('button', { name: 'タスク', exact: true }).click();
  await page.getByRole('treeitem', { name: seed.tasks[kind].title }).click();
  await page.getByRole('button', { name: 'その他の操作' }).waitFor();
}

export async function openChat({ page, harness, seed }: Ctx): Promise<void> {
  await page.addInitScript((id) => localStorage.setItem(`azito.windowView.${id}`, 'chat'), seed.chat.windowId);
  await page.goto(`${harness.baseUrl}/workspace/${seed.projectId}`);
  await page.getByRole('button', { name: 'オブジェクト', exact: true }).click();
  await page.getByPlaceholder('タイトル・ID・ブランチで検索…').fill(seed.chat.label);
  await page.locator('.row-hover').first().click();
  await page.getByRole('region', { name: '会話ログ' }).waitFor();
}

const at = async (page: Page, url: string): Promise<void> => {
  await page.goto(url);
  await page.getByRole('button', { name: '検索' }).or(page.getByRole('button', { name: '稼働ステータス' })).first().waitFor();
};

const server = (path: string): Screen => ({ viewport: 'pc', open: ({ page, harness }) => at(page, `${harness.baseUrl}/servers${path}`) });
const task = (kind: TaskKind): Screen => ({ viewport: 'pc', open: (ctx) => openTask(ctx, kind) });
/** Opened wide (the way in differs on a phone), then narrowed. */
const onPhone = (open: Screen['open']): Screen => ({
  viewport: 'mobile',
  open: async (ctx) => {
    await open(ctx);
    await ctx.page.setViewportSize(PHONE);
  },
});

export const screens: Record<string, Screen> = {
  'task-open': task('open'),
  'task-nounit': task('nounit'),
  'task-running': task('running'),
  'task-plan': task('plan'),
  'task-question': task('question'),
  'task-approval': task('approval'),
  'task-review': task('review'),
  chat: { viewport: 'pc', open: openChat },
  'server-list': server(''),
  'server-overview': server('/local'),
  'server-setup': server('/local/setup'),
  'server-windows': server('/local/windows'),
  'server-danger': server('/local/danger'),
  'server-offline': server('/offline-agent'),
  'server-offline-setup': server('/offline-agent/setup'),
  'server-offline-danger': server('/offline-agent/danger'),
  'm-task': { viewport: 'mobile', open: (ctx) => openTaskOnPhone(ctx, 'running') },
  'm-task-review': { viewport: 'mobile', open: (ctx) => openTaskOnPhone(ctx, 'review') },
  'm-chat': onPhone(openChat),
  'm-server-list': onPhone(({ page, harness }) => at(page, `${harness.baseUrl}/servers`)),
  'm-server': onPhone(({ page, harness }) => at(page, `${harness.baseUrl}/servers/local`)),
};
