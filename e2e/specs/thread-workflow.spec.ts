// A workflow from the screen of a thread on a phone: started, followed and stopped by touch, through a real hub with a
// scripted `claude` (fixtures/chatHub.ts).
import { execFileSync } from 'node:child_process';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000, viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

let hub: ChatHub;
let threadId: number;
const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });

test.beforeAll(async () => {
  hub = await startChatHub();
  const git = (...args: string[]) => execFileSync('git', ['-C', hub.projectDir, ...args]);
  git('init', '-b', 'main');
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '--allow-empty', '-m', 'first');
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await post('/execution-profiles', { name: 'std', label: '標準', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
  threadId = (await post<{ id: number }>('/threads', { title: '一覧を絞り込む', projectId: hub.projectId })).id;
});
test.afterAll(async () => { await hub.stop(); });

async function openThread(page: Page): Promise<void> {
  await page.addInitScript(([token, id]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    const tab = { id: `thread:${id}`, kind: 'thread', title: null, openerId: null, data: { threadId: Number(id) } };
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
  }, [hub.harness.uiToken, String(threadId)] as const);
  await page.goto(hub.harness.baseUrl);
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'ワークフローを始める' });
async function openDialog(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'スレッドのメニュー' }).tap();
  await page.getByRole('menuitem', { name: 'ワークフローを始める' }).or(page.getByRole('button', { name: 'ワークフローを始める' })).tap();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole('combobox', { name: 'ワークフロー' }).selectOption({ label: '開発の標準' });
}

test('starts a workflow, keeps a pressed row in place while the run changes, and stops it', async ({ page }) => {
  await openThread(page);
  await openDialog(page);
  await page.evaluate(() => history.back());
  await expect(dialog(page)).toBeHidden();

  await openDialog(page);
  await dialog(page).getByRole('textbox', { name: '依頼文' }).fill('一覧を日付で絞り込みたい');
  await expect(dialog(page).getByText('計画', { exact: true })).toBeVisible();
  // The repository has no remote: said before the start, which it does not refuse.
  await expect(dialog(page).getByText('このリポジトリにはリモート origin がありません。', { exact: false })).toBeVisible();
  // Nothing runs off to the side.
  expect(await dialog(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog(page).getByRole('button', { name: '始める', exact: true }).tap();
  await expect(dialog(page)).toBeHidden();
  const conversation = page.getByRole('button', { name: /^会話 W-/ });
  // The worktree is made before the conversation is.
  await expect(conversation).toHaveCount(1, { timeout: 60_000 });

  // From here on each read has one more partner above the real one, as when the rows of a step grow.
  await page.route(/\/workflow-runs\/\d+$/, async (route) => {
    const response = await route.fetch();
    const run = await response.json() as { steps: Array<{ partners: Array<Record<string, unknown>> }> };
    const [first] = run.steps[0].partners;
    run.steps[0].partners.unshift({ ...first, rowId: 999_999, sessionId: 999_999, sessionNumber: 999 });
    await route.fulfill({ response, json: run });
  });
  const touch = await page.context().newCDPSession(page);
  await conversation.scrollIntoViewIfNeeded();
  const box = (await conversation.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  const read = page.waitForResponse((res) => /\/workflow-runs\/\d+$/.test(res.url()));
  await hub.harness.api(`/threads/${threadId}`, { method: 'PATCH', body: JSON.stringify({ title: '一覧を絞り込む（改）' }) });
  await read;
  await expect(page.getByRole('button', { name: '会話 W-999' })).toHaveCount(0);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  // The conversation that was pressed is the one that opens.
  await expect(page.getByRole('tab', { name: /ワークフロー/ })).toHaveAttribute('aria-selected', 'false');
  await page.getByRole('tab', { name: /ワークフロー/ }).tap();
  await page.unroute(/\/workflow-runs\/\d+$/);

  await page.getByRole('button', { name: '止める', exact: true }).tap();
  await page.getByRole('alertdialog').getByRole('button', { name: '止める' }).tap();
  await expect(page.locator('.workflow-run-head').getByRole('status')).toHaveText('止めました');
});

test('opens the permission request a step waits with from the step', async ({ page }) => {
  test.setTimeout(150_000);
  await post('/execution-profiles', { name: 'asks', label: '確認する', harness: 'claude', model: null, effort: null, permissionMode: 'default', extraArgs: [] });
  threadId = (await post<{ id: number }>('/threads', { title: '許可を求める仕事', projectId: hub.projectId })).id;
  await openThread(page);
  await openDialog(page);
  await dialog(page).getByRole('combobox', { name: '既定の実行設定' }).selectOption('asks');
  // The scripted `claude` asks to run the command named after `permit:`.
  await dialog(page).getByRole('textbox', { name: '依頼文' }).fill('permit:ls で中身を確かめる');
  await dialog(page).getByRole('button', { name: '始める', exact: true }).tap();
  await expect(dialog(page)).toBeHidden();

  await page.getByRole('button', { name: '確認の項目を開く' }).tap({ timeout: 90_000 });
  // The item of that request, with the buttons that answer it.
  await expect(page.getByRole('radio', { name: '1 回だけ' })).toBeVisible();
  await expect(page.getByText('Bash の許可')).toBeVisible();
  await expect(page.getByText('もう終わっています。')).toHaveCount(0);
});

test('withdraws a start that had no answer, and goes back to what was written', async ({ page }) => {
  threadId = (await post<{ id: number }>('/threads', { title: '返事の無い仕事', projectId: hub.projectId })).id;
  await openThread(page);
  await openDialog(page);
  await dialog(page).getByRole('combobox', { name: '既定の実行設定' }).selectOption('std');
  await dialog(page).getByRole('textbox', { name: '依頼文' }).fill('返事の無い依頼');
  // The request never gets to the hub.
  await page.route(/\/workflow-runs$/, (route) => route.abort());
  await dialog(page).getByRole('button', { name: '始める', exact: true }).tap();
  await expect(dialog(page).getByRole('alert')).toContainText('返事がありません');
  await expect(dialog(page).getByRole('textbox', { name: '依頼文' })).toHaveAttribute('readonly', '');
  const answered = page.waitForResponse((res) => res.url().endsWith('/workflow-runs/withdraw'));
  await dialog(page).getByRole('button', { name: 'やめて、入力に戻る' }).tap();
  expect(await (await answered).json()).toEqual({ run: null });
  await expect(dialog(page).getByRole('textbox', { name: '依頼文' })).toBeEditable();
  await expect(dialog(page).getByRole('textbox', { name: '依頼文' })).toHaveValue('返事の無い依頼');
});

test('leads to the execution profile settings where there is no profile', async ({ page }) => {
  threadId = (await post<{ id: number }>('/threads', { title: '実行設定の無い仕事', projectId: hub.projectId })).id;
  await page.route(/\/api\/execution-profiles$/, (route) => route.fulfill({ json: [] }));
  await openThread(page);
  await openDialog(page);
  await dialog(page).getByRole('button', { name: '設定を開く' }).tap();
  await expect(page).toHaveURL(/\/settings\/execution-profiles$/);
  await expect(page.getByText('ワークフローのステップを、どの AI・モデル・深さ・許可で動かすかを、名前を付けて管理します。')).toBeVisible();
});
