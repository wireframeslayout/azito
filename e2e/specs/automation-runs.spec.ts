// The runs of an automation from the screen, through a real hub: a scheduled time over issues comes, a person approves, the
// run is carried out by a scripted claude; then it is tried, run again and called off. On a wide screen and on a phone.
// The issues are those of a fake on this machine. Instead of waiting for the hour, the hub's database is told that the
// time that has just passed is still waited for.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';
import { startFakeGitHub, type FakeGitHub } from '../fixtures/fakeGitHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

// eslint-disable-next-line @typescript-eslint/no-require-imports
const Database = require('better-sqlite3');

let hub: ChatHub;
let github: FakeGitHub;
let repositoryId: number;

const get = <T,>(url: string) => hub.harness.api<T>(url);
const post = <T,>(url: string, body: object, method = 'POST') => hub.harness.api<T>(url, { method, body: JSON.stringify(body) });
/** Pictures are written only where asked for. */
const shot = async (page: Page, name: string) => {
  const folder = process.env.AZITO_E2E_SHOTS;
  if (folder) await page.screenshot({ path: path.join(folder, `${name}.png`) });
};
const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
/** The minute that has just begun: the schedule's only time, which has passed and is to come again tomorrow. */
const DUE_AT = new Date(Math.floor(Date.now() / 60_000) * 60_000);

const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

test.beforeAll(async () => {
  hub = await startChatHub();
  github = await startFakeGitHub(['First broken link', 'Second broken link', 'Third broken link', 'Fourth broken link', 'Fifth broken link', 'Sixth broken link']);
  const git = (...args: string[]) => execFileSync('git', ['-C', hub.projectDir, ...args]);
  git('init', '-b', 'main');
  git('-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', 'commit', '--allow-empty', '-m', 'first');
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await post('/execution-profiles', { name: 'std', label: 'std', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
  repositoryId = (await post<{ id: number }>(`/projects/${hub.projectId}/repositories`, { url: github.url, provider: 'github', owner: 'o', repo_name: 'r', token: 'e2e' })).id;
  write(path.join(hub.harness.dataDir, 'sidekicks', 'e2e-plan', 'SKILL.md'), '---\nname: e2e-plan\ndescription: e2e-plan\n---\nphase:plan {{task.description}}\n');
  write(path.join(hub.harness.dataDir, 'workflows', 'e2e-watch.toml'), `name = "e2e-watch"
label = "Watch"

[input]
kind = "request"
label = "request"
required = true

[trigger]
allow = ["now", "schedule"]
default = "now"
events = []

[run]
each = "subthread"
max_parallel = 1

[[steps]]
id = "plan"
skill = "e2e-plan"
`);
});
test.afterAll(async () => {
  await hub.stop();
  await github.stop();
});

async function makeEnabled(name: string): Promise<{ id: number; threadId: number }> {
  const automation = await post<{ id: number; threadId: number }>('/automations', {
    projectId: hub.projectId, name, workflow: 'e2e-watch', defaultProfile: 'std',
    trigger: { kind: 'schedule', days: 'daily', times: [DUE_AT.toISOString().slice(11, 16)], timeZone: 'UTC' },
    target: { kind: 'issues', repositoryId, labels: ['auto'], allowedAuthors: [] }, maxParallel: 1,
  });
  const preview = await post<{ fingerprint: string | null; problems: unknown[] }>(`/automations/${automation.id}/preview`, {});
  expect(preview.problems).toEqual([]);
  await post(`/automations/${automation.id}/enable`, { fingerprint: preview.fingerprint, includeExisting: true });
  return automation;
}

/** The scheduled time is waited for again, as if it had not come yet: the hub takes it at its next look. */
function comeDue(automationId: number): void {
  const db = new Database(path.join(hub.harness.dataDir, 'data.g2.db'));
  try {
    db.prepare("DELETE FROM automation_seen WHERE automation_id = ? AND source_key LIKE 'at:%'").run(automationId);
    db.prepare('UPDATE automations SET next_at = ? WHERE id = ?').run(DUE_AT.toISOString(), automationId);
  } finally {
    db.close();
  }
}

async function openThread(page: Page, threadId: number): Promise<void> {
  await page.addInitScript(([token, id]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    if (localStorage.getItem('azito.frame.next.tabs') === null) {
      const tab = { id: `thread:${id}`, kind: 'thread', title: null, openerId: null, data: { threadId: Number(id) } };
      localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
    }
  }, [hub.harness.uiToken, String(threadId)] as const);
  await page.goto(hub.harness.baseUrl);
}

const list = (page: Page) => page.getByRole('region', { name: '回の一覧' });
const row = (page: Page, number: number) => list(page).locator('.fire-row').filter({ has: page.getByText(`#${number}`, { exact: true }) });
const dialog = (page: Page) => page.getByRole('dialog').filter({ visible: true }).last();

async function approve(fireNumber: number, automationId: number): Promise<void> {
  const { fires } = await get<{ fires: { id: number; number: number }[] }>(`/automations/${automationId}/fires`);
  const id = String(fires.find((fire) => fire.number === fireNumber)!.id);
  const { items } = await get<{ items: { source: string; itemId: string; rev: string }[] }>('/waiting-items');
  const item = items.find((each) => each.source === 'automation_fire' && each.itemId === id)!;
  await post('/held-answers', { id: randomUUID(), source: item.source, itemId: id, rev: item.rev, openedDetail: true, answer: { action: 'start' } });
}

/** Back to the thread's own tab, from whatever was opened over it. */
async function backToThread(page: Page, threadId: number): Promise<void> {
  await page.evaluate((id) => {
    const tab = { id: `thread:${id}`, kind: 'thread', title: null, openerId: null, data: { threadId: id } };
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
  }, threadId);
  await page.goto(hub.harness.baseUrl);
  await expect(list(page)).toBeVisible();
}

async function wholeLife(page: Page, name: string, label: string): Promise<void> {
  const automation = await makeEnabled(name);
  await openThread(page, automation.threadId);
  await expect(list(page).getByText('回はまだありません')).toBeVisible();

  // The time comes: an issue waits for a person, and its row leads to what is asked.
  comeDue(automation.id);
  await expect(row(page, 1).getByText('承認待ち')).toBeVisible({ timeout: 60_000 });
  await expect(row(page, 1)).toContainText('作者: someone');
  await shot(page, `${label}-waiting`);
  await row(page, 1).locator('button.fire-row-main').click();
  await expect(page.getByText('エージェントに渡す文（全文）')).toBeVisible();
  await approve(1, automation.id);
  await backToThread(page, automation.threadId);
  await expect(row(page, 1).getByText('済み')).toBeVisible({ timeout: 60_000 });
  // A finished run's row leads to the run itself.
  await row(page, 1).locator('button.fire-row-main').click();
  await expect(page.locator('.workflow-tab')).toBeVisible();
  await backToThread(page, automation.threadId);

  // Tried once, on an issue chosen from the list.
  await page.getByRole('button', { name: 'いま 1 回だけ試す' }).click();
  await dialog(page).getByRole('combobox').selectOption('2');
  await expect(dialog(page).getByText('What is asked in issue 2.')).toBeVisible();
  // The workflow has no step that pushes.
  await expect(dialog(page)).toContainText('コマンドやファイルの変更は本当に行います');
  await expect(dialog(page).getByRole('textbox', { name: 'イシューの番号' })).toHaveValue('2');
  await expect(dialog(page).getByRole('button', { name: '試す' })).toBeDisabled();
  await dialog(page).getByRole('checkbox').check();
  await shot(page, `${label}-trial`);
  expect(await dialog(page).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog(page).getByRole('button', { name: '試す' }).click();
  await expect(dialog(page)).toContainText('#2 を始めました');
  await dialog(page).getByRole('button', { name: '閉じる' }).click();
  await expect(row(page, 2).getByText('済み')).toBeVisible({ timeout: 60_000 });
  await expect(row(page, 2)).toContainText('試した');

  // Run again, on the whole text.
  await row(page, 1).getByRole('button', { name: 'もう一度' }).click();
  await expect(dialog(page)).toContainText('作者にかかわらず');
  await dialog(page).getByRole('checkbox').check();
  await dialog(page).getByRole('button', { name: 'もう一度動かす' }).click();
  await expect(dialog(page)).toContainText('#3 を始めました');
  await dialog(page).getByRole('button', { name: '閉じる' }).click();
  await expect(row(page, 3).getByText('済み')).toBeVisible({ timeout: 60_000 });
  await expect(row(page, 3)).toContainText('#1 をもう一度');

  // One that waits is called off.
  comeDue(automation.id);
  // The keyboard is still in the list, which adds no row by itself meanwhile: it says there is one, and shows it when asked.
  await page.getByRole('button', { name: '新しい回があります' }).click({ timeout: 60_000 });
  await expect(row(page, 4).getByText('承認待ち')).toBeVisible();
  await row(page, 4).getByRole('button', { name: '取り消す' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取り消す' }).click();
  await expect(row(page, 4).getByText('取り消した')).toBeVisible();
  await shot(page, `${label}-list`);
  expect(await overflows(page)).toBe(false);
}

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('runs at a time, is approved, tried, run again and called off', async ({ page }) => {
    test.setTimeout(420_000);
    await wholeLife(page, '夜の見回り', 'wide');
    // Finished runs do not fill the sidebar, which says how the automation stands.
    const tree = page.getByRole('tree');
    await expect(tree.getByRole('treeitem', { name: /夜の見回り/ })).toContainText('入っている');
    await expect(tree.getByRole('treeitem', { name: /broken link/ })).toHaveCount(0);
    await shot(page, 'wide-sidebar');
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('does the same, keeps the pressed row under the finger, and fits 320px in a light theme', async ({ page }) => {
    test.setTimeout(420_000);
    await wholeLife(page, '朝の見回り', 'phone');
    const { automations } = await get<{ automations: { id: number; name: string }[] }>('/automations');
    const made = automations.find((automation) => automation.name === '朝の見回り')!;

    // A finished run that changed nothing has had its folder cleared away, and says so.
    await backToThread(page, made.threadId);
    for (const number of [1, 2, 3]) await expect(row(page, number)).toContainText('作業フォルダーは片付けました（変更なし）', { timeout: 120_000 });
    await expect(list(page)).not.toContainText('残っている作業フォルダー');

    // A run is added, ends and has its folder cleared while a finger is down on a row: the row pressed is the one opened.
    const pressed = row(page, 3).locator('button.fire-row-main');
    await pressed.scrollIntoViewIfNeeded();
    const box = (await pressed.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    const preview = await post<{ fingerprint: string }>(`/automations/${made.id}/trial/preview`, { issue: 5 });
    await post(`/automations/${made.id}/trial`, { issue: 5, fingerprint: preview.fingerprint, requestId: randomUUID() });
    await expect(page.getByRole('button', { name: '新しい回があります' })).toBeVisible();
    await expect(row(page, 5)).toHaveCount(0);
    await expect.poll(async () => (await get<{ fires: { number: number; worktree: { state: string } | null }[] }>(`/automations/${made.id}/fires`))
      .fires.find((fire) => fire.number === 5)?.worktree?.state, { timeout: 120_000 }).toBe('removed');
    // Longer than the screen waits between two reads.
    await page.waitForTimeout(2_000);
    expect((await pressed.boundingBox())!.y).toBe(box.y);
    await shot(page, 'phone-arrived');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(list(page)).toBeHidden();
    await expect(page.getByRole('heading', { name: /First broken link/ })).toBeVisible();
    await expect(page.locator('.workflow-tab')).toBeVisible();

    await page.addInitScript((saved) => { localStorage.setItem('azito-terminal-theme', saved); },
      JSON.stringify({ version: 1, global: { palette: { background: '#ffffff', foreground: '#1a1a1a' }, background: { scope: 'app' } }, customThemes: {}, projectOverrides: {} }));
    await page.setViewportSize({ width: 320, height: 700 });
    await backToThread(page, made.threadId);
    expect(await overflows(page)).toBe(false);
    await shot(page, 'narrow-light-list');
  });
});
