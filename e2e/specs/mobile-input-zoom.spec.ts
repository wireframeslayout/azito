// iOS zooms the page in when a field with text under 16px takes the focus, and leaves it there. Every field a finger can reach is
// measured on the screens a phone uses; pinching has to stay possible.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', actionTimeout: 15_000 });

const FIELDS = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"], [type="hidden"]), select, textarea, [contenteditable="true"]';

/** The fields on screen now that would zoom, and how many were looked at. */
const measure = (page: Page) => page.evaluate((fields) => {
  const all = [...document.querySelectorAll<HTMLElement>(fields)];
  const small = all.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
    .map((el) => `${el.tagName.toLowerCase()} ${el.getAttribute('placeholder') ?? el.getAttribute('aria-label') ?? el.className} ${getComputedStyle(el).fontSize}`);
  return { count: all.length, small, wide: document.documentElement.scrollWidth };
}, FIELDS);

test('no field makes a phone zoom in when it takes the focus', async ({ app, harness }) => {
  test.setTimeout(180_000);
  const dir = path.join(harness.rootDir, 'zoom-project');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'note.ts'), 'const a = 1;\n');
  const project = await harness.createProject('zoom');
  await harness.api(`/projects/${project}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });

  const fieldsShown = async (what: string) => {
    await expect(async () => expect((await measure(app)).count, what).toBeGreaterThan(0)).toPass();
    const { small, wide } = await measure(app);
    expect(small, what).toEqual([]);
    expect(wide, what).toBeLessThanOrEqual(app.viewportSize()!.width);
  };

  for (const section of ['appearance', 'keyboard', 'providers', 'storage', 'resources', 'devices', 'wiki', 'security', 'system']) {
    await app.goto(`${harness.baseUrl}/settings/${section}`);
    await app.waitForTimeout(500);
    const { small, wide } = await measure(app);
    expect(small, section).toEqual([]);
    expect(wide, section).toBeLessThanOrEqual(390);
  }

  await app.goto(`${harness.baseUrl}/projects/new`);
  await fieldsShown('a new project');

  await app.goto(`${harness.baseUrl}/servers`);
  await app.getByRole('button', { name: 'サーバーを追加' }).click();
  await fieldsShown('adding a server');

  // The workspace's panels, on a tablet's width: its menus are reached there without the phone's drawer; the pointer is still a finger.
  await app.setViewportSize({ width: 1280, height: 800 });
  const workspace = `${harness.baseUrl}/workspace/${project}`;
  await app.goto(workspace);
  await app.getByTitle('オブジェクト', { exact: true }).click();
  await app.getByRole('button', { name: 'ウィンドウを追加' }).first().click();
  await expect(app.getByPlaceholder('例: dev')).toBeVisible();
  await fieldsShown('adding a window');

  await app.goto(workspace);
  await app.getByTitle('オブジェクト', { exact: true }).click();
  await app.getByRole('button', { name: 'チャット', exact: true }).click();
  await app.getByRole('button', { name: '新しいチャット' }).click();
  await expect(app.getByRole('textbox', { name: '最初の発言' })).toBeVisible();
  await fieldsShown('a new chat');

  await app.goto(workspace);
  await app.getByTitle('タスク', { exact: true }).click();
  await app.getByTitle('新規タスク').click();
  await expect(app.getByPlaceholder('実行する作業内容')).toBeVisible();
  await fieldsShown('a new task');

  await app.goto(workspace);
  await app.getByTitle('ファイル', { exact: true }).click();
  await app.getByText('note.ts', { exact: true }).click();
  await expect(app.locator('.cm-content')).toBeVisible();
  await fieldsShown('a file being edited');

  const agent = await harness.startFakeAgent('e2e-zoom', 'agent', { supervised: false });
  const windowId = await harness.registerAgentWindow(project, agent.target);
  await app.setViewportSize({ width: 390, height: 844 });
  await app.goto(`${workspace}?windowId=${windowId}&server=local`);
  await expect(app.getByRole('textbox', { name: 'プロンプトを入力…' }).or(app.locator('.xterm-helper-textarea')).first()).toBeAttached();
  await fieldsShown('a window');

  expect(await app.locator('meta[name="viewport"]').getAttribute('content')).not.toMatch(/maximum-scale|user-scalable/);
});
