import type { Page } from '@playwright/test';
import type { Harness } from '../fixtures/harness';
import { test, expect } from '../fixtures/test';

// ストレージのサイドバーのうち、jsdom では確かめられないもの（実際のフォーカスの移り方・タッチ・重なり）。
// S3 は使わず、ストレージの API だけを応答で差し替える。
test.use({ serviceWorkers: 'block' });

const FILES = ['a.txt', 'b.txt', 'c.txt'];

async function openStorage(app: Page, harness: Harness, name: string, collapsed = false): Promise<void> {
  const projectId = await harness.createProject(name);
  const root = `**/api/projects/${projectId}/storage`;
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await app.route(`${root}/status`, (route) => route.fulfill(json({ state: 'ready' })));
  await app.route(`${root}/stat?**`, (route) => route.fulfill(json({ count: 3, totalSize: 3072, truncated: false })));
  await app.route(`${root}/entries?**`, (route) => route.fulfill(json({
    folders: new URL(route.request().url()).searchParams.get('prefix') === '' ? [{ name: 'folder', prefix: 'folder/' }] : [],
    files: FILES.map((file) => ({ key: `projects/${projectId}/${file}`, displayName: file, size: 1024, lastModified: '2026-10-24T09:00:00.000Z' })),
    nextCursor: null,
  })));
  await app.addInitScript(([id, isCollapsed]) => {
    localStorage.setItem(`workspace-mode-${id}`, 'storage');
    localStorage.setItem('workspace-sidebar-collapsed', String(isCollapsed));
  }, [projectId, collapsed] as const);
  await app.goto(`${harness.baseUrl}/workspace/${projectId}`);
}
const rowOf = (app: Page, name: string) => app.getByRole('row', { name: new RegExp(`^${name},`) });

test('名前の変更中に絞り込みの欄を押すと、フォーカスはその欄に残る', async ({ app, harness }) => {
  await openStorage(app, harness, 'storage-rename-focus');
  await rowOf(app, 'a.txt').focus();
  await app.keyboard.press('F2');
  await expect(app.getByRole('textbox', { name: '名前を変更' })).toBeFocused();
  const filter = app.getByRole('textbox', { name: 'このフォルダを絞り込む' });
  await filter.click();
  await expect(app.getByRole('textbox', { name: '名前を変更' })).toHaveCount(0);
  await app.keyboard.type('b.t');
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue('b.t');
});

test('行の Space 2 回は選択の切り替えで、横断検索は開かない', async ({ app, harness }) => {
  await openStorage(app, harness, 'storage-space');
  await rowOf(app, 'a.txt').focus();
  await app.keyboard.press('Space');
  await expect(rowOf(app, 'a.txt')).toHaveAttribute('aria-selected', 'true');
  await app.keyboard.press('Space');
  await expect(rowOf(app, 'a.txt')).toHaveAttribute('aria-selected', 'false');
  await expect(app.getByRole('combobox', { name: '検索' })).toHaveCount(0);
});

test('畳んだサイドバーから開いた移動先の中を押しても、画面は残る', async ({ app, harness }) => {
  await openStorage(app, harness, 'storage-popover', true);
  await app.getByRole('button', { name: 'ストレージ' }).first().click();
  await rowOf(app, 'a.txt').click({ button: 'right' });
  await app.getByRole('menuitem', { name: '移動…' }).click();
  const dialog = app.getByRole('dialog', { name: /を移動/ });
  await dialog.getByRole('button', { name: 'folder' }).click();
  await expect(dialog.getByRole('button', { name: 'ここに移動' })).toBeEnabled();
  await app.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(rowOf(app, 'a.txt')).toBeVisible();
});

test.describe('タブレット', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1180, height: 820 } });

  test('長押しはメニューだけを開き、「選択」からタップで複数を選べる', async ({ app, harness }) => {
    await openStorage(app, harness, 'storage-tablet');
    await app.evaluate(() => {
      (window as unknown as { drags: number }).drags = 0;
      document.addEventListener('dragstart', (event) => { if (!event.defaultPrevented) (window as unknown as { drags: number }).drags += 1; });
    });
    const box = await rowOf(app, 'a.txt').boundingBox();
    if (!box) throw new Error('row is not visible');
    const point = { x: Math.round(box.x + 60), y: Math.round(box.y + box.height / 2) };
    const cdp = await app.context().newCDPSession(app);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await app.waitForTimeout(1200);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(app.getByRole('menu')).toHaveCount(1);
    expect(await app.evaluate(() => (window as unknown as { drags: number }).drags)).toBe(0);
    await app.getByRole('menuitem', { name: '選択', exact: true }).tap();
    await rowOf(app, 'c.txt').tap();
    await expect(rowOf(app, 'a.txt')).toHaveAttribute('aria-selected', 'true');
    await expect(rowOf(app, 'c.txt')).toHaveAttribute('aria-selected', 'true');
    await expect(app.getByText('2 件を選択').first()).toBeVisible();
  });
});
