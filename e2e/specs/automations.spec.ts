// An automation from the screen, through a real hub: made, checked, turned on, turned off, changed and deleted, on a wide
// screen and on a phone. The hub's clock does not reach the time set, so nothing is run.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
const post = <T,>(url: string, body: object, method = 'POST') => hub.harness.api<T>(url, { method, body: JSON.stringify(body) });
/** Pictures are written only where asked for. */
const shot = async (page: Page, name: string) => {
  const folder = process.env.AZITO_E2E_SHOTS;
  if (folder) await page.screenshot({ path: path.join(folder, `${name}.png`) });
};
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);

test.beforeAll(async () => {
  hub = await startChatHub();
  const git = (...args: string[]) => execFileSync('git', ['-C', hub.projectDir, ...args]);
  git('init', '-b', 'main');
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '--allow-empty', '-m', 'first');
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await post('/execution-profiles', { name: 'std', label: '標準', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
});
test.afterAll(async () => { await hub.stop(); });

async function openNew(page: Page): Promise<void> {
  await page.addInitScript(([token, project]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    if (localStorage.getItem('azito.frame.next.tabs') === null) {
      const tab = { id: 'new-thread', kind: 'new-thread', title: null, openerId: null, data: { projectId: Number(project) } };
      localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
    }
  }, [hub.harness.uiToken, String(hub.projectId)] as const);
  await page.goto(hub.harness.baseUrl);
}

const review = (page: Page) => page.getByRole('dialog', { name: /^内容を確認/ });
const bar = (page: Page) => page.getByRole('region', { name: 'オートメーション' });

async function make(page: Page, name: string): Promise<void> {
  // What is chosen to begin with is a thread, written in at once.
  await page.getByRole('tab', { name: 'オートメーション' }).click();
  await page.getByRole('combobox', { name: 'プロジェクト' }).selectOption(String(hub.projectId));
  await page.getByRole('textbox', { name: '名前' }).fill(name);
  await page.getByRole('combobox', { name: 'ワークフロー' }).selectOption('dev-standard');
  await page.getByRole('combobox', { name: '既定の実行設定' }).selectOption('std');
  await page.getByRole('textbox', { name: '依頼内容' }).fill('古いファイルを探してください');
  await expect(page.locator('.automation-next li')).toHaveCount(3);
}

async function wholeLife(page: Page, name: string, label: string): Promise<void> {
  await openNew(page);
  await make(page, name);
  await shot(page, `${label}-form`);
  expect(await overflows(page)).toBe(false);
  // What is half written is there after the page is read again.
  await page.reload();
  await expect(page.getByRole('textbox', { name: '依頼内容' })).toHaveValue('古いファイルを探してください');
  await page.getByRole('button', { name: '作成', exact: true }).click();

  await expect(bar(page).getByText('無効')).toBeVisible();
  await bar(page).getByRole('button', { name: '有効にする' }).click();
  await expect(review(page).getByText('push して PR を作るステップがあります')).toBeVisible();
  // However long what is read, turning on is in sight.
  await expect(review(page).getByRole('button', { name: '有効にする', exact: true })).toBeInViewport({ ratio: 1 });
  await shot(page, `${label}-review`);
  expect(await review(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await review(page).getByRole('button', { name: '有効にする', exact: true }).click();
  await expect(bar(page).getByText('有効')).toBeVisible();
  await expect(bar(page).getByText(/次回:/)).toBeVisible();
  await shot(page, `${label}-on`);

  const skill = await hub.harness.api<{ body: string }>('/sidekicks/planning-default');
  await post('/sidekicks/planning-default', { body: `${skill.body}\n${label}で足した行` }, 'PUT');
  await bar(page).getByRole('button', { name: '内容を確認' }).click();
  await expect(review(page).getByRole('heading', { name: '前に有効にしたときから変わったこと' })).toBeVisible();
  await expect(review(page).getByRole('list', { name: 'スキル planning-default' })).toContainText(`${label}で足した行`);
  await shot(page, `${label}-changes`);
  await review(page).getByRole('button', { name: 'キャンセル' }).click();

  await bar(page).getByRole('button', { name: '無効にする' }).click();
  await expect(bar(page).getByText('無効')).toBeVisible();

  await bar(page).getByRole('button', { name: '編集' }).click();
  await page.getByRole('textbox', { name: '名前' }).fill(`${name}（改）`);
  await page.getByRole('button', { name: '保存' }).click();
  await expect(bar(page)).toBeVisible();

  await bar(page).getByRole('button', { name: '削除' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '削除' }).click();
  await expect(bar(page)).toBeHidden();
}

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('makes, checks, turns on and off, changes and deletes an automation', async ({ page }) => {
    await wholeLife(page, '夜の見回り', 'wide');
  });
});

test.describe('the ways in from a project', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('opens the form from the list of workflows, and from a workflow with it chosen', async ({ page }) => {
    await page.addInitScript(([token, project]) => {
      sessionStorage.setItem('azito_ui_token', token);
      localStorage.setItem('azito-language', 'ja');
      localStorage.setItem('azito.workspaceFrame', 'next');
      const id = `project:${project}`;
      const tab = { id, kind: 'project', title: null, openerId: null, data: { projectId: Number(project), section: 'workflows' } };
      localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: id }));
    }, [hub.harness.uiToken, String(hub.projectId)] as const);
    await page.goto(hub.harness.baseUrl);
    const panel = page.getByRole('tabpanel').filter({ visible: true });
    const workflow = panel.getByRole('combobox', { name: 'ワークフロー' });

    await panel.getByRole('button', { name: '新規オートメーション' }).click();
    await expect(panel.getByRole('combobox', { name: 'プロジェクト' })).toHaveValue(String(hub.projectId));
    await expect(workflow).toHaveValue('');

    await page.getByRole('tab', { name: 'chat' }).click();
    await panel.getByRole('button', { name: /開発の標準/ }).click();
    // The one of the workflow that is open; the list has its own above it.
    await panel.getByRole('article').getByRole('button', { name: '新規オートメーション' }).click();
    await expect(workflow).toHaveValue('dev-standard');
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('does the same with nothing running off to the side', async ({ page }) => {
    await wholeLife(page, '朝の見回り', 'phone');
  });

  test('reads in a light theme', async ({ page }) => {
    const theme = { version: 1, global: { palette: { background: '#ffffff', foreground: '#1a1a1a' }, background: { scope: 'app' } }, customThemes: {}, projectOverrides: {} };
    await page.addInitScript((saved) => { localStorage.setItem('azito-terminal-theme', saved); }, JSON.stringify(theme));
    await openNew(page);
    await make(page, '夕の見回り');
    await shot(page, 'light-form');
    await page.getByRole('button', { name: '作成', exact: true }).tap();
    await bar(page).getByRole('button', { name: '有効にする' }).tap();
    await expect(review(page).getByText('std: コマンドを確かめずに実行')).toBeVisible();
    await shot(page, 'light-review');
  });

  test('takes no tap for a button another has come in the place of, and fits 320px', async ({ page }) => {
    await openNew(page);
    await make(page, '昼の見回り');
    await page.getByRole('button', { name: '作成', exact: true }).tap();
    await bar(page).getByRole('button', { name: '有効にする' }).tap();
    await review(page).getByRole('button', { name: '有効にする', exact: true }).tap();
    const off = bar(page).getByRole('button', { name: '無効にする' });
    await expect(off).toBeVisible();
    const { automations } = await hub.harness.api<{ automations: { id: number; name: string }[] }>('/automations');
    const made = automations.find((automation) => automation.name === '昼の見回り')!;

    const touch = await page.context().newCDPSession(page);
    const box = (await off.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    // Turned off from elsewhere while the finger is down: "turn on" comes to stand where "turn off" was.
    await post(`/automations/${made.id}/disable`, {});
    await expect(bar(page).getByRole('button', { name: '有効にする' })).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(review(page)).toBeHidden();

    await page.setViewportSize({ width: 320, height: 700 });
    expect(await overflows(page)).toBe(false);
    await shot(page, 'narrow-bar');
    await bar(page).getByRole('button', { name: '有効にする' }).tap();
    await expect(review(page).getByRole('button', { name: '有効にする', exact: true })).toBeInViewport();
    expect(await review(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await shot(page, 'narrow-review');
  });
});
