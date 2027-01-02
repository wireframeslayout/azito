// The Git and diff tabs inside a thread of the new screen: from the list of changes to the diff, and by touch.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: hub.projectDir });
const write = (name: string, text: string) => writeFileSync(path.join(hub.projectDir, name), text);
const lines = (word: string) => Array.from({ length: 60 }, (_, i) => `${word} ${i}`).join('\n') + '\n';

test.beforeAll(async () => {
  hub = await startChatHub();
  git('init', '-q', '-b', 'main');
  write('aaa.txt', lines('a'));
  write('zzz.txt', lines('z'));
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  git('checkout', '-q', '-b', 'work');
  write('aaa.txt', lines('A'));
  write('zzz.txt', lines('Z'));
  git('commit', '-q', '-am', 'change both');
  write('new.txt', 'untracked\n');
  await hub.harness.api(`/projects/${hub.projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ branch: 'main' }) });
});
test.afterAll(async () => { await hub.stop(); });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const gitTab = (page: Page) => page.locator('.git-body').filter({ visible: true });
const row = (page: Page, name: string) => gitTab(page).getByRole('button', { name });

/** A new thread of the project, with a Git tab opened from "+". */
async function openGit(page: Page, title: string): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  const { id } = await hub.harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title, projectId: hub.projectId }) });
  await page.goto(`${hub.harness.baseUrl}/?thread=${id}`);
  await page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true }).first().click();
  const sheet = page.getByRole('dialog', { name: 'タブを追加' });
  // A narrow screen has a sheet, a wide one a menu: whichever comes.
  await sheet.getByRole('button', { name: 'Git' }).or(page.getByRole('menuitem', { name: 'Git' })).click();
  await expect(row(page, 'zzz.txt')).toBeVisible();
}

test('a changed file opens the diff at it, and both are back after a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await openGit(page, 'Git を見る');
  await expect(gitTab(page)).toContainText('work');
  await expect(row(page, 'new.txt')).toContainText('新規（未登録）');
  await expect(row(page, 'change both')).toBeVisible();
  await shot(page, 'git-wide');

  // By the keyboard alone.
  await row(page, 'zzz.txt').focus();
  await page.keyboard.press('Enter');
  const diff = page.locator('.git-diff').filter({ visible: true });
  const header = diff.getByRole('button', { name: /zzz\.txt/ }).last();
  await expect(header).toBeInViewport();
  await shot(page, 'diff-wide');

  await page.reload();
  await expect(header).toBeInViewport();
  await page.getByRole('tab', { name: /^Git: / }).click();
  await expect(row(page, 'zzz.txt')).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 720 } });

  test('a row that moves under the finger is not opened for another', async ({ page }) => {
    await openGit(page, '電話で Git');
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // The answers are fetched at once and handed over on release: a finger held too long is no tap.
    let fetched = 0;
    await page.route('**/api/servers/*/git/diff?*', async (route) => {
      const response = await route.fetch();
      fetched += 1;
      await held;
      await route.fulfill({ response });
    });
    write('aab.txt', 'comes in above\n');
    await page.getByRole('button', { name: '再読み込み' }).tap();
    await expect.poll(() => fetched).toBeGreaterThanOrEqual(1);

    // Held on the last row of the files while one is added above it.
    const box = (await row(page, 'new.txt').boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    release();
    await expect(row(page, 'aab.txt')).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await expect(page.locator('.git-diff').filter({ visible: true }).getByRole('button', { name: /new\.txt/ }).last()).toBeVisible();

    await page.setViewportSize({ width: 320, height: 720 });
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, 'phone-diff');
    await page.getByRole('tab', { name: /^Git: / }).tap();
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, 'phone-git');
  });
});
