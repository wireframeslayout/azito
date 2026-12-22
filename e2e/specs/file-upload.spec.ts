import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect, type Harness } from '../fixtures/test';

const MB = 1024 * 1024;

async function openFiles(app: Page, harness: Harness, name: string): Promise<string> {
  const dir = path.join(harness.rootDir, name);
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'meeting.md'), 'old');
  const project = await harness.createProject(name);
  await harness.api(`/projects/${project}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });
  await app.goto(`${harness.baseUrl}/workspace/${project}`);
  await app.getByTitle('ファイル', { exact: true }).click();
  await expect(app.getByText('docs', { exact: true })).toBeVisible();
  return dir;
}

const file = (name: string, content: string | Buffer) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(content) });

async function choose(app: Page, open: () => Promise<void>, files: Parameters<Awaited<ReturnType<Page['waitForEvent']>>['setFiles']>[0]): Promise<void> {
  const chooser = app.waitForEvent('filechooser');
  await open();
  await (await chooser).setFiles(files);
}

async function fromAddMenu(app: Page, item: string): Promise<void> {
  await app.getByRole('button', { name: '追加', exact: true }).click();
  await app.getByRole('menuitem', { name: item }).click();
}

async function drop(target: Locator, names: string[]): Promise<void> {
  const transfer = await target.page().evaluateHandle((list) => {
    const data = new DataTransfer();
    for (const name of list) data.items.add(new File([name], name));
    return data;
  }, names);
  await target.dispatchEvent('dragover', { dataTransfer: transfer });
  await target.dispatchEvent('drop', { dataTransfer: transfer });
}

/** The file's content once it is there: its row shows up (with its progress) before the hub has put the file in place. */
async function arrives(dir: string, relative: string, content: string): Promise<void> {
  const target = path.join(dir, relative);
  await expect.poll(() => (fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null)).toBe(content);
}
const read = (dir: string, relative: string) => fs.readFileSync(path.join(dir, relative), 'utf8');

test('uploads from the add menu, a folder’s menu and a drop', async ({ app, harness }) => {
  const dir = await openFiles(app, harness, 'upload-entries');

  await choose(app, () => fromAddMenu(app, 'ファイルをアップロード…'), [file('top.txt', 'top')]);
  await expect(app.getByText('top.txt', { exact: true })).toBeVisible();
  await arrives(dir, 'top.txt', 'top');

  await choose(app, async () => {
    await app.getByText('docs', { exact: true }).click({ button: 'right' });
    await app.getByRole('menuitem', { name: 'ここにアップロード…' }).click();
  }, [file('here.txt', 'here')]);
  await expect(app.getByText('here.txt', { exact: true })).toBeVisible();
  await arrives(dir, 'docs/here.txt', 'here');

  // A file row stands for its folder, the empty area for the top.
  await drop(app.getByText('meeting.md', { exact: true }), ['dropped.txt']);
  await expect(app.getByText('dropped.txt', { exact: true })).toBeVisible();
  await arrives(dir, 'docs/dropped.txt', 'dropped.txt');
  await drop(app.locator('.file-tree-area'), ['outer.txt']);
  await arrives(dir, 'outer.txt', 'outer.txt');
});

test('asks once about taken names: keep both, skip, overwrite', async ({ app, harness }) => {
  const dir = await openFiles(app, harness, 'upload-conflicts');
  await app.getByText('docs', { exact: true }).click();
  const send = (content: string) => choose(app, async () => {
    await app.getByText('docs', { exact: true }).click({ button: 'right' });
    await app.getByRole('menuitem', { name: 'ここにアップロード…' }).click();
  }, [file('meeting.md', content)]);
  const dialog = app.getByRole('dialog', { name: '同じ名前のファイルが 1 件あります' });

  await send('both');
  await expect(dialog.getByRole('button', { name: '両方残す' })).toBeFocused();
  await dialog.getByRole('button', { name: '両方残す' }).click();
  await expect(app.getByText('meeting (2).md', { exact: true })).toBeVisible();
  await arrives(dir, 'docs/meeting (2).md', 'both');
  expect(read(dir, 'docs/meeting.md')).toBe('old');

  await send('skipped');
  await dialog.getByRole('button', { name: 'スキップ' }).click();
  await expect(dialog).toHaveCount(0);
  expect(read(dir, 'docs/meeting.md')).toBe('old');

  await send('over');
  await dialog.getByRole('button', { name: '上書き' }).click();
  await arrives(dir, 'docs/meeting.md', 'over');
  expect(fs.readdirSync(path.join(dir, 'docs')).sort()).toEqual(['meeting (2).md', 'meeting.md']);
});

test('refuses a file over the limit and says where to change it', async ({ app, harness }) => {
  await harness.api('/files/upload-settings', { method: 'PUT', body: JSON.stringify({ maxFileSize: MB }) });
  try {
    const dir = await openFiles(app, harness, 'upload-limit');
    await choose(app, () => fromAddMenu(app, 'ファイルをアップロード…'), [file('big.bin', Buffer.alloc(MB + 1)), file('exact.bin', Buffer.alloc(MB))]);
    await expect(app.getByRole('alert').filter({ hasText: '1 件を送れませんでした' })).toContainText('大きすぎます（上限 1 MB');
    await expect(app.getByText('exact.bin', { exact: true })).toBeVisible();
    await expect.poll(() => fs.readdirSync(dir).sort()).toEqual(['docs', 'exact.bin']);
  } finally {
    await harness.api('/files/upload-settings', { method: 'PUT', body: JSON.stringify({ maxFileSize: 100 * MB }) });
  }
});

test('uploads a folder as it is, without .git', async ({ app, harness }) => {
  const dir = await openFiles(app, harness, 'upload-folder');
  const source = path.join(harness.rootDir, 'upload-source', 'site');
  fs.mkdirSync(path.join(source, 'css'), { recursive: true });
  fs.mkdirSync(path.join(source, '.git'));
  fs.writeFileSync(path.join(source, 'index.html'), 'page');
  fs.writeFileSync(path.join(source, 'css', 'a.css'), 'css');
  fs.writeFileSync(path.join(source, '.git', 'HEAD'), 'ref');
  await choose(app, () => fromAddMenu(app, 'フォルダをアップロード…'), source);
  await expect(app.getByText('site', { exact: true })).toBeVisible();
  await arrives(dir, 'site/css/a.css', 'css');
  await arrives(dir, 'site/index.html', 'page');
  expect(fs.existsSync(path.join(dir, 'site', '.git'))).toBe(false);
});

test('offers a sheet with photos on a phone', async ({ app, harness }) => {
  await app.setViewportSize({ width: 390, height: 844 });
  const dir = path.join(harness.rootDir, 'upload-phone');
  fs.mkdirSync(dir, { recursive: true });
  const project = await harness.createProject('upload-phone');
  await harness.api(`/projects/${project}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });
  await app.goto(`${harness.baseUrl}/workspace/${project}`);
  await app.getByRole('button', { name: /メニュー|ナビ/ }).first().click();
  await app.getByText('ファイル', { exact: true }).click();
  await app.getByRole('button', { name: '追加', exact: true }).click();
  await choose(app, () => app.getByRole('button', { name: '写真・動画をアップロード' }).click(), [file('photo.png', 'png')]);
  await expect(app.getByText('photo.png', { exact: true })).toBeVisible();
});

/** Holds the hub's answer to the uploads until released. */
async function holdUploads(app: Page): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await app.route('**/files/upload', async (route) => { await held; await route.continue().catch(() => undefined); });
  return release;
}

test('keeps the upload while the search view is shown', async ({ app, harness }) => {
  const dir = await openFiles(app, harness, 'upload-switch');
  const release = await holdUploads(app);
  await choose(app, () => fromAddMenu(app, 'ファイルをアップロード…'), [file('late.txt', 'late')]);
  await expect(app.getByText(/に送信中/)).toBeVisible();
  await app.getByRole('button', { name: 'ファイルを検索' }).click();
  await expect(app.getByText(/に送信中/)).toHaveCount(0);
  release();
  await expect(app.getByText('1 件を送りました')).toBeVisible();
  await arrives(dir, 'late.txt', 'late');
  await app.getByRole('button', { name: 'ファイルツリー' }).click();
  await expect(app.getByText('late.txt', { exact: true })).toBeVisible();
});

test('stops a running upload and sends it again', async ({ app, harness }) => {
  const dir = await openFiles(app, harness, 'upload-cancel');
  const release = await holdUploads(app);
  await choose(app, () => fromAddMenu(app, 'ファイルをアップロード…'), [file('one.txt', 'one'), file('two.txt', 'two')]);
  await app.getByRole('button', { name: 'アップロードを中止' }).click();
  const failed = app.getByRole('alert').filter({ hasText: '2 件を送れませんでした' });
  await expect(failed).toContainText('未送信（中止しました）');
  expect(fs.readdirSync(dir)).toEqual(['docs']);
  release();
  await app.unroute('**/files/upload');
  await failed.getByRole('button', { name: 'すべてもう一度' }).click();
  await arrives(dir, 'two.txt', 'two');
  await expect(failed).toHaveCount(0);
});
