// 開いているものや書きかけを失いうる操作: 未保存のタブ、離脱の警告、ほかのプロジェクトのタスクへの窓の追加、
// タスクのタブのドラッグ。台帳の P0317・P0318・P0334・P0335・P0848。

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, type Harness } from '../fixtures/test';
import { createGitRepo } from '../fixtures/scriptedTask';

const repos: string[] = [];
test.afterAll(() => repos.forEach((repo) => fs.rmSync(repo, { recursive: true, force: true })));

async function projectWithRepo(harness: Harness, name: string): Promise<{ id: number; repo: string }> {
  const repo = createGitRepo();
  repos.push(repo);
  fs.writeFileSync(path.join(repo, 'notes.txt'), '最初の行\n');
  const id = await harness.createProject(name);
  await harness.api(`/projects/${id}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: repo }) });
  return { id, repo };
}

/** ファイルを開いて 1 文字書き足し、未保存のタブにする。 */
async function editWithoutSaving(app: Page, harness: Harness, projectId: number): Promise<void> {
  await app.goto(`${harness.baseUrl}/workspace/${projectId}`);
  await app.getByRole('navigation', { name: 'ローカルメニュー' }).getByRole('button', { name: 'ファイル', exact: true }).click();
  await app.getByText('notes.txt', { exact: true }).click();
  await app.locator('.cm-content').filter({ visible: true }).click();
  await app.keyboard.press('Control+End');
  await app.keyboard.type('書きかけ');
}

/** タブの列の ×。名前を持たないので、名前の書かれた欄の隣を指す。 */
const closeButton = (app: Page) => app.locator('xpath=//span[contains(., "notes.txt")]/following-sibling::span[contains(@class, "icon-btn")]').first();

test('P0317: 未保存のタブを閉じるときは確認し、やめると書きかけが残り、破棄すると閉じる', async ({ app, harness }) => {
  const { id, repo } = await projectWithRepo(harness, 'e2e-dirty-close');
  await editWithoutSaving(app, harness, id);
  const editor = app.locator('.cm-content').filter({ visible: true });

  await closeButton(app).click();
  const dialog = app.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await expect(editor).toContainText('書きかけ');

  await closeButton(app).click();
  await app.getByRole('alertdialog').getByRole('button', { name: /破棄/ }).click();
  await expect(editor).toHaveCount(0);
  expect(fs.readFileSync(path.join(repo, 'notes.txt'), 'utf8')).toBe('最初の行\n');
});

test('P0318: 未保存のタブがあるまま再読み込みすると、ブラウザの警告が出る。保存したあとは出ない', async ({ app, harness }) => {
  const { id, repo } = await projectWithRepo(harness, 'e2e-dirty-leave');
  await editWithoutSaving(app, harness, id);
  const asked: string[] = [];
  app.on('dialog', (dialog) => {
    asked.push(dialog.type());
    void dialog.dismiss();
  });

  // 断ると、再読み込みは起きない。
  await app.evaluate(() => location.reload());
  await expect.poll(() => asked).toEqual(['beforeunload']);
  await expect(app.locator('.cm-content').filter({ visible: true })).toContainText('書きかけ');

  await app.keyboard.press('Control+s');
  await expect.poll(() => fs.readFileSync(path.join(repo, 'notes.txt'), 'utf8')).toContain('書きかけ');
  // 画面の側が保存済みになるまで待つ。
  await expect(app.getByText('●')).toHaveCount(0);
  await app.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('P0334 / P0335: ほかのプロジェクトのタスクから窓を追加すると、そのプロジェクトのサーバーと作業ディレクトリで開き、タスクの端末として選ばれる', async ({ app, harness }) => {
  const own = await projectWithRepo(harness, 'e2e-add-own');
  const other = await projectWithRepo(harness, 'e2e-add-other');
  const task = await harness.api<{ id: number }>('/tasks', {
    method: 'POST',
    body: JSON.stringify({ project_id: other.id, server_name: 'local', title: '別のプロジェクトのタスク', description: '本文', base_branch: 'main' }),
  });
  await harness.startFakeAgent('e2e-add', 'agent', { supervised: false });

  // タブはプロジェクトをまたいで残る: 相手のプロジェクトでタスクを開いてから、こちらへ移る。
  await app.goto(`${harness.baseUrl}/workspace/${other.id}`);
  await app.getByRole('button', { name: 'タスク', exact: true }).click();
  await app.getByRole('treeitem', { name: '別のプロジェクトのタスク' }).click();
  await expect(app.getByRole('button', { name: '説明', exact: true }).first()).toBeVisible();
  await app.goto(`${harness.baseUrl}/workspace/${own.id}`);
  await expect(app.getByRole('button', { name: '説明', exact: true }).first()).toBeVisible();

  await app.getByRole('button', { name: 'タブを開く' }).click();
  await app.getByRole('menuitem', { name: /ウィンドウ/ }).click();
  const dialog = app.getByRole('dialog', { name: 'ウィンドウを追加' });
  await expect(dialog.getByRole('textbox', { name: '/path/to/project' })).toHaveValue(other.repo);
  await dialog.getByText('詳細: 既存ウィンドウをインポート').click();
  await dialog.getByRole('button', { name: '単一ウィンドウ' }).click();
  const select = dialog.locator('select', { has: app.locator('option', { hasText: 'e2e-add' }) });
  await select.selectOption(await select.locator('option', { hasText: 'e2e-add' }).first().getAttribute('value'));
  await dialog.getByRole('button', { name: '追加', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const windows = await harness.api<Array<{ tmuxTarget: string }>>(`/tasks/${task.id}/windows`);
  expect(windows.map((w) => w.tmuxTarget)).toEqual([expect.stringContaining('e2e-add:')]);
  expect(await harness.api<unknown[]>(`/projects/${other.id}/windows`)).toHaveLength(1);
  expect(await harness.api<unknown[]>(`/projects/${own.id}/windows`)).toHaveLength(0);
  // 追加した窓の端末が、タスクの画面に出る。
  await expect(app.locator('.xterm').filter({ visible: true }).first()).toBeVisible();
});

test('P0848: タスクのタブは、端へ落とすと分割し、別の区画へ落とすと移る', async ({ app, harness }) => {
  const { id } = await projectWithRepo(harness, 'e2e-tab-drag');
  await harness.api('/tasks', {
    method: 'POST',
    body: JSON.stringify({ project_id: id, server_name: 'local', title: 'タブを動かすタスク', description: '本文', base_branch: 'main' }),
  });
  await app.setViewportSize({ width: 1440, height: 900 });
  await app.goto(`${harness.baseUrl}/workspace/${id}`);
  await app.getByRole('button', { name: 'タスク', exact: true }).click();
  await app.getByRole('treeitem', { name: 'タブを動かすタスク' }).click();
  const tab = (name: string) => app.getByRole('button', { name, exact: true }).filter({ visible: true }).first();
  // 区画ごとに「タブを開く」が 1 つある。
  const panes = app.getByRole('button', { name: 'タブを開く' }).filter({ visible: true });
  await expect(tab('説明')).toBeVisible();
  await expect(panes).toHaveCount(1);

  // 右の端へ落とすと、区画が分かれる。
  const description = await app.getByText('本文', { exact: true }).filter({ visible: true }).boundingBox();
  const panel = await app.locator('main, #root').first().boundingBox();
  await tab('Unit').dragTo(app.locator('#root'), { targetPosition: { x: panel!.width - 40, y: description!.y } });
  await expect(panes).toHaveCount(2);
  const x = async (name: string) => (await tab(name).boundingBox())!.x;
  expect(await x('Unit')).toBeGreaterThan((await x('説明')) + 300);

  // 元の区画のタブの列へ戻すと、区画が 1 つに戻る。
  await tab('Unit').dragTo(tab('説明'));
  await expect(panes).toHaveCount(1);
  await expect(tab('Unit')).toBeVisible();
});
