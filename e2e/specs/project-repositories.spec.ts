// A project's repositories: issues and pull requests from a fake API (nothing is asked of a real forge), and threads started
// from an issue through a real hub and a scripted `claude`.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });
test.describe.configure({ timeout: 150_000 });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

interface Listed { id: number; title: string; projectId: number | null }
interface Reference { kind: string; title: string; target: { url?: string | null; ref?: string } }
const threads = async () => (await hub.harness.api<{ threads: Listed[] }>('/threads')).threads;
const referencesOf = (id: number) => hub.harness.api<Reference[]>(`/threads/${id}/references`);
const issueUrl = (number: number) => `https://github.com/acme/repo/issues/${number}`;
const ISSUE = 'E2E issue';

async function folderOf(projectId: number, name: string): Promise<void> {
  const dir = path.join(hub.harness.rootDir, name);
  fs.mkdirSync(dir, { recursive: true });
  await hub.harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });
  await hub.harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', path: dir }) });
}

async function project(name: string, repositoryUrl = 'https://github.com/acme/repo', provider = 'github'): Promise<number> {
  const id = await hub.harness.createProject(name);
  await folderOf(id, name);
  await hub.harness.api(`/projects/${id}/repositories`, {
    method: 'POST', body: JSON.stringify({ url: repositoryUrl, provider, owner: 'acme', repo_name: 'repo' }),
  });
  return id;
}

const issueOf = (number: number, title: string, htmlUrl: string) => ({
  number, title, body: 'Issue details', state: 'open', labels: [], user: { login: 'alice', avatarUrl: '' },
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', htmlUrl,
});

/** The forge's side of a project's repository. */
async function fakeForge(page: Page | BrowserContext, projectId: number, issues = [issueOf(12, ISSUE, issueUrl(12))]): Promise<void> {
  // Whatever is not faked below fails here and never reaches the hub, which would ask the real forge.
  await page.route(`**/api/projects/${projectId}/remote-*`, (route) => route.fulfill({ status: 502, json: { error: 'not faked' } }));
  await page.route(`**/api/projects/${projectId}/remote-*/**`, (route) => route.fulfill({ status: 502, json: { error: 'not faked' } }));
  await page.route(`**/api/projects/${projectId}/remote-issues?*`, (route) => route.fulfill({ json: { issues, hasMore: false } }));
  await page.route(`**/api/projects/${projectId}/remote-issues/*?*`, (route) => {
    const number = Number(new URL(route.request().url()).pathname.split('/').pop());
    return route.fulfill({ json: issues.find((issue) => issue.number === number) });
  });
}

async function signIn(page: Page | BrowserContext): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
}

const box = (page: Page) => page.getByRole('textbox', { name: '最初の発言' });
const reference = (page: Page) => page.getByRole('group', { name: 'イシュー参照' });
const sidebarNew = (page: Page) => page.getByRole('complementary').getByRole('button', { name: '新しいスレッド' });
const closeNew = (page: Page) => page.getByRole('button', { name: '新しいスレッド を閉じる' }).click();

async function openProject(page: Page, name: string): Promise<void> {
  await page.goto(`${hub.harness.baseUrl}/projects`);
  // The sidebar's threads name their project too: the row of the list of projects is the one with its counts.
  await page.getByRole('button', { name: new RegExp(`${name}.*ウィンドウ`) }).click();
}

async function openIssue(page: Page, number = 12): Promise<void> {
  await page.getByRole('tab', { name: 'リポジトリ' }).click();
  await page.locator(`[data-project-issue="${number}"]`).click();
  await expect(page.getByText('Issue details')).toBeVisible();
}

/** From the project's list of issues to the form of a new thread. */
async function startFromIssue(page: Page, name: string): Promise<void> {
  await signIn(page);
  await openProject(page, name);
  await openIssue(page);
  await page.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await expect(reference(page)).toContainText(`acme/repo#12 · ${ISSUE}`);
}

/** The thread a send made: the one that was not there before. */
async function send(page: Page, before: readonly Listed[]): Promise<Listed> {
  await page.getByRole('button', { name: '開始' }).click();
  const added = async () => (await threads()).filter((thread) => !before.some((old) => old.id === thread.id));
  await expect.poll(async () => (await added()).length).toBe(1);
  await expect.poll(async () => (await added())[0].title).not.toBe('');
  return (await added())[0];
}

async function expectIssueThread(thread: Listed): Promise<void> {
  expect(thread.title).toBe(ISSUE);
  expect(await referencesOf(thread.id)).toMatchObject([{ kind: 'issue', title: ISSUE, target: { url: issueUrl(12), ref: 'acme/repo#12' } }]);
}

async function expectPlainThread(thread: Listed, text: string): Promise<void> {
  await expect.poll(async () => (await threads()).find((item) => item.id === thread.id)?.title).toBe(text);
  expect(await referencesOf(thread.id)).toEqual([]);
}

test('a reference taken off stays off through a reload', async ({ page }) => {
  const id = await project('repo-removed');
  await fakeForge(page, id);
  await startFromIssue(page, 'repo-removed');
  await reference(page).getByRole('button', { name: 'イシュー参照を外す' }).click();
  await expect(box(page)).toBeFocused();
  await box(page).fill('removed then written');
  await page.reload();
  await expect(box(page)).toHaveValue('removed then written');
  await expect(reference(page)).toHaveCount(0);
  await expectPlainThread(await send(page, await threads()), 'removed then written');
});

test('"start here" of another project leaves the issue behind and keeps the text', async ({ page }) => {
  const id = await project('repo-from');
  const other = await project('repo-there');
  await fakeForge(page, id);
  await startFromIssue(page, 'repo-from');
  await box(page).fill('written before moving');
  await openProject(page, 'repo-there');
  await page.getByRole('button', { name: 'この場所でスレッドを始める' }).click();
  await expect(box(page)).toHaveValue('written before moving');
  await expect(reference(page)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'プロジェクト', exact: true })).toHaveValue(String(other));
  const thread = await send(page, await threads());
  expect(thread.projectId).toBe(other);
  await expectPlainThread(thread, 'written before moving');
});

test('cancelled, a new thread has no issue', async ({ page }) => {
  const id = await project('repo-cancel');
  await fakeForge(page, id);
  await startFromIssue(page, 'repo-cancel');
  await page.getByRole('button', { name: 'キャンセル' }).click();
  await expect(box(page)).toHaveCount(0);
  await sidebarNew(page).click();
  await expect(reference(page)).toHaveCount(0);
  await box(page).fill('after cancel');
  await expectPlainThread(await send(page, await threads()), 'after cancel');
});

test("the sidebar's new thread leaves the issue behind and keeps the text", async ({ page }) => {
  const id = await project('repo-sidebar');
  await fakeForge(page, id);
  await startFromIssue(page, 'repo-sidebar');
  await box(page).fill('kept by the sidebar');
  await sidebarNew(page).click();
  await expect(box(page)).toHaveValue('kept by the sidebar');
  await expect(reference(page)).toHaveCount(0);
  await expectPlainThread(await send(page, await threads()), 'kept by the sidebar');
});

test('closed, opened from the issue again and reloaded, the thread gets the issue', async ({ page }) => {
  const id = await project('repo-reopen');
  await fakeForge(page, id);
  await startFromIssue(page, 'repo-reopen');
  await box(page).fill('written then closed');
  await closeNew(page);
  await openProject(page, 'repo-reopen');
  await openIssue(page);
  await page.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await expect(box(page)).toHaveValue('written then closed');
  await page.getByRole('tab', { name: 'repo-reopen' }).click();
  await page.getByRole('tab', { name: '新しいスレッド' }).click();
  await page.reload();
  await expect(box(page)).toHaveValue('written then closed');
  await expect(reference(page)).toContainText('acme/repo#12');
  await expectIssueThread(await send(page, await threads()));
});

test('a lost answer makes one thread, which the issue then opens inside the screen', async ({ page }) => {
  const id = await project('repo-lost');
  await fakeForge(page, id, [issueOf(12, ISSUE, issueUrl(12))]);
  await startFromIssue(page, 'repo-lost');
  await box(page).fill('only once');
  let lose = true;
  await page.route('**/api/threads', async (route) => {
    if (route.request().method() !== 'POST' || !lose) return route.continue();
    const answer = await route.fetch();
    if (answer.status() !== 201) return route.fulfill({ response: answer });
    lose = false;
    return route.abort();
  });
  const before = await threads();
  await page.getByRole('button', { name: '開始' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '作れたか分かりません' })).toBeVisible();
  await page.reload();
  await expect(box(page)).toHaveValue('only once');
  await expect(reference(page)).toContainText('acme/repo#12');
  const made = await send(page, before);
  await expectIssueThread(made);

  // Something is written for the next one; the issue's thread is then opened from the issue, without loading the page anew.
  await sidebarNew(page).click();
  await box(page).fill('left in the other tab');
  await page.evaluate(() => { (window as unknown as { stayed: boolean }).stayed = true; });
  await page.getByRole('tab', { name: 'repo-lost' }).click();
  await openIssue(page);
  // The newest first: an earlier test has a thread of the same issue on this hub.
  await page.getByRole('button', { name: `スレッドを開く: ${ISSUE}` }).first().click();
  await expect(page.locator('[id^="next-tabpanel-thread"]').filter({ visible: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true);
  await page.getByRole('tab', { name: '新しいスレッド' }).click();
  await expect(box(page)).toHaveValue('left in the other tab');
  await expect(reference(page)).toHaveCount(0);
  // The thread lists the reference as an issue.
  await page.getByRole('tab', { name: new RegExp(ISSUE) }).first().click();
  expect(await referencesOf(made.id)).toMatchObject([{ kind: 'issue' }]);
});

test('a GitLab work item starts a thread with a URL reference, found again from the issue', async ({ page }) => {
  const url = 'https://gitlab.example.test/acme/repo/-/work_items/12';
  const title = '😀'.repeat(140);
  const id = await project('repo-work-item', 'https://gitlab.example.test/acme/repo', 'gitlab');
  await fakeForge(page, id, [issueOf(12, title, url)]);
  await signIn(page);
  await openProject(page, 'repo-work-item');
  await openIssue(page);
  await page.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await box(page).fill('work item');
  const thread = await send(page, await threads());
  expect(thread.title).toBe('😀'.repeat(100));
  expect(await referencesOf(thread.id)).toMatchObject([{ kind: 'url', target: { url }, title: '😀'.repeat(100) }]);
  await page.getByRole('tab', { name: 'repo-work-item' }).click();
  await expect(page.getByRole('button', { name: /^スレッドを開く: / })).toBeVisible();
});

test('on a 390px screen: lists that fail, scroll and are returned to', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const id = await project('repo-narrow');
  const issues = Array.from({ length: 30 }, (_, index) => issueOf(index + 1, `issue ${index + 1}`, issueUrl(index + 1)));
  let rejectMore = true;
  await page.route(`**/api/projects/${id}/remote-issues?*`, (route) => {
    const next = new URL(route.request().url()).searchParams.get('page') === '2';
    if (next && rejectMore) return route.fulfill({ status: 400, json: { error: 'continuation rejected' } });
    return route.fulfill({ json: { issues: next ? [] : issues, hasMore: !next } });
  });
  let rejectDetail = true;
  await page.route(`**/api/projects/${id}/remote-issues/30?*`, (route) => rejectDetail
    ? route.fulfill({ status: 502, json: { error: 'upstream unavailable' } })
    : route.fulfill({ json: issues[29] }));
  await page.route(`**/api/projects/${id}/remote-pulls?*`, (route) => route.fulfill({ json: {
    pullRequests: [{ ...issueOf(17, 'E2E pull request title', 'https://github.com/acme/repo/pull/17'), draft: false, headBranch: 'topic', baseBranch: 'main' }], hasMore: false,
  } }));
  await signIn(page);
  await openProject(page, 'repo-narrow');
  await page.getByRole('tab', { name: 'リポジトリ' }).click();
  await page.getByRole('button', { name: 'プルリクエスト' }).click();
  const pullTitle = page.getByText('E2E pull request title');
  await expect(pullTitle).toBeVisible();
  expect(await pullTitle.evaluate((element) => {
    const expected = document.createElement('span');
    expected.style.color = 'var(--text)';
    document.body.append(expected);
    const color = getComputedStyle(expected).color;
    expected.remove();
    return getComputedStyle(element).color === color;
  })).toBe(true);
  await page.getByRole('button', { name: 'Issues', exact: true }).click();
  await expect(page.locator('[data-project-issue="30"]')).toHaveCount(1);
  // The list scrolls inside the section: its last rows can be reached by the wheel.
  await page.locator('[data-project-issue="1"]').hover();
  await expect.poll(async () => {
    await page.mouse.wheel(0, 2000);
    const rect = await page.locator('[data-project-issue="30"]').boundingBox();
    return rect !== null && rect.y + rect.height <= 700;
  }).toBe(true);
  await page.getByRole('button', { name: 'さらに読み込む' }).click();
  const failed = page.getByRole('alert').filter({ hasText: 'continuation rejected' });
  await expect(failed).toBeVisible();
  await expect(page.getByRole('button', { name: 'さらに読み込む' })).toBeVisible();
  rejectMore = false;
  await failed.getByRole('button').click();
  await expect(failed).toHaveCount(0);
  const search = page.getByPlaceholder('Issueを検索...');
  await search.fill('retain this filter');
  await page.locator('[data-project-issue="30"]').click();
  const detailFailed = page.getByRole('alert').filter({ hasText: 'upstream unavailable' });
  await expect(detailFailed).toBeVisible();
  rejectDetail = false;
  await detailFailed.getByRole('button').click();
  await expect(page.getByText('Issue details')).toBeVisible();
  await page.locator('[data-issue-back]').click();
  await expect(search).toHaveValue('retain this filter');
  // The keyboard is back on the row it left from.
  await expect(page.locator('[data-project-issue="30"]')).toBeFocused();
  await page.locator('[data-project-issue="30"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Issue details')).toBeVisible();
  await expect(page.locator('[data-issue-back]')).toBeFocused();
  await page.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await expect(reference(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The form ends above the menu; the menu goes to the threads and back to the form, which keeps what it has.
  const menu = page.getByRole('navigation', { name: '下のメニュー' });
  const menuTop = async () => (await menu.boundingBox())!.y;
  const bottomOf = async (locator: Locator) => { const rect = (await locator.boundingBox())!; return rect.y + rect.height; };
  await expect(menu).toBeVisible();
  for (const part of [box(page), page.getByRole('button', { name: '開始' }), reference(page)]) expect(await bottomOf(part)).toBeLessThanOrEqual(await menuTop());
  await box(page).fill('on a phone');
  await menu.getByRole('button', { name: /^スレッド/ }).click();
  await expect(page.getByRole('region', { name: 'スレッドの一覧' })).toBeVisible();
  await menu.getByRole('button', { name: /^新規/ }).click();
  await expect(box(page)).toHaveValue('on a phone');
  // The menu's new thread is a plain one, as the sidebar's is.
  await expect(reference(page)).toHaveCount(0);
  // Back in the section: the last row can be reached above the menu, and the way back from an issue works.
  await page.getByRole('button', { name: /タブの一覧/ }).filter({ visible: true }).click();
  await page.getByRole('dialog', { name: '開いているタブ' }).getByRole('button', { name: /^repo-narrow/ }).first().click();
  await expect(page.getByText('Issue details')).toBeVisible();
  await page.locator('[data-issue-back]').click();
  await page.locator('[data-project-issue="30"]').scrollIntoViewIfNeeded();
  expect(await bottomOf(page.locator('[data-project-issue="30"]'))).toBeLessThanOrEqual(await menuTop());
  await page.locator('[data-project-issue="30"]').click();
  await expect(page.getByRole('button', { name: 'このイシューでスレッドを始める' })).toBeVisible();
});

test('two tabs of the browser each send their own issue', async ({ context, page }) => {
  const id = await project('repo-two-tabs');
  await fakeForge(context, id, [issueOf(21, 'first of two', issueUrl(21)), issueOf(22, 'second of two', issueUrl(22))]);
  await signIn(context);
  const fromIssue = async (on: Page, number: number) => {
    await openProject(on, 'repo-two-tabs');
    await openIssue(on, number);
    await on.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
    await expect(reference(on)).toContainText(`acme/repo#${number}`);
  };
  const made = async (thread: Listed, number: number) => expect(await referencesOf(thread.id)).toMatchObject([{ kind: 'issue', target: { url: issueUrl(number) } }]);

  // One writes; the other starts from another issue, then asks for a plain new thread.
  await fromIssue(page, 21);
  await box(page).fill('written in the first tab');
  const other = await context.newPage();
  await fromIssue(other, 22);
  await expect(reference(page)).toContainText('acme/repo#21');
  await sidebarNew(other).click();
  await expect(reference(other)).toHaveCount(0);
  await expect(reference(page)).toContainText('acme/repo#21');
  await made(await send(page, await threads()), 21);

  // While one sends, the other asks for the same issue: it keeps it once the send has gone through.
  await sidebarNew(page).click();
  await fromIssue(page, 21);
  await box(page).fill('held on the way');
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/threads', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const answer = await route.fetch();
    await released;
    return route.fulfill({ response: answer });
  });
  await page.getByRole('button', { name: '開始' }).click();
  await fromIssue(other, 21);
  release();
  await expect(page.getByRole('tab', { name: /first of two/ }).first()).toBeVisible();
  await expect(box(other)).toHaveValue('');
  await expect(reference(other)).toContainText('acme/repo#21');
  // The copy it would take after a reload is its own too. (A reload itself would show the tabs the first one saved.)
  expect(await other.evaluate(() => sessionStorage.getItem('azito.transcript.draftChoices.new-thread.issue'))).toContain(issueUrl(21));
});

test('an issue taken off in one tab of the browser stays with the other, also through its reload', async ({ context, page }) => {
  const id = await project('repo-own-copy');
  await fakeForge(context, id);
  await signIn(context);
  await startFromIssue(page, 'repo-own-copy');
  const other = await context.newPage();
  await openProject(other, 'repo-own-copy');
  await openIssue(other);
  await other.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await reference(other).getByRole('button', { name: 'イシュー参照を外す' }).click();
  await page.reload();
  await expect(reference(page)).toContainText('acme/repo#12');
});

test('another issue asked for during a send keeps the screen', async ({ page }) => {
  const id = await project('repo-during');
  await fakeForge(page, id, [issueOf(31, 'sent one', issueUrl(31)), issueOf(32, 'next one', issueUrl(32))]);
  await signIn(page);
  await openProject(page, 'repo-during');
  await openIssue(page, 31);
  await page.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  await box(page).fill('on the way');
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/threads', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const answer = await route.fetch();
    await released;
    return route.fulfill({ response: answer });
  });
  await page.getByRole('button', { name: '開始' }).click();
  await page.getByRole('tab', { name: 'repo-during' }).click();
  await page.locator('[data-issue-back]').click();
  await page.locator('[data-project-issue="32"]').click();
  await page.getByRole('button', { name: 'このイシューでスレッドを始める' }).click();
  release();
  await expect(page.getByRole('status').filter({ hasText: 'スレッドを作りました' })).toBeVisible();
  await expect(reference(page)).toContainText('acme/repo#32');
  await expect(box(page)).toHaveValue('');
});
