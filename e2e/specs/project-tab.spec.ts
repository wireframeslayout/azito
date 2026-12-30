// The tab of a project on the new screen: from the list of projects to a file, to Git and its diff, and to a new thread.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: hub.projectDir });
const write = (name: string, text: string) => writeFileSync(path.join(hub.projectDir, name), text);

test.beforeAll(async () => {
  hub = await startChatHub();
  git('init', '-q', '-b', 'main');
  write('alpha.txt', 'alpha\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  git('checkout', '-q', '-b', 'work');
  write('zzz.txt', 'z\n');
  git('add', '.');
  git('commit', '-q', '-m', 'add z');
});
test.afterAll(async () => { await hub.stop(); });

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const fileRow = (page: Page, name: string) => page.locator('.files-list .row-hover', { hasText: name });
const editor = (page: Page) => page.locator('.files-content .cm-content').filter({ visible: true });
const gitBody = (page: Page) => page.locator('.git-body').filter({ visible: true });
const section = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

/** The tab of the project, chosen in the list of projects. */
async function openProject(page: Page): Promise<void> {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [hub.harness.uiToken]);
  await page.goto(`${hub.harness.baseUrl}/projects`);
  await page.getByRole('button').filter({ has: page.getByText('chat', { exact: true }) }).click();
  await expect(fileRow(page, 'alpha.txt')).toBeVisible();
}

for (const [label, viewport] of [['wide', { width: 1440, height: 800 }], ['phone', { width: 390, height: 720 }]] as const) {
  test(`a file is saved, its diff opened and a thread started there (${label})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openProject(page);
    await fileRow(page, 'alpha.txt').click();
    await editor(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(label);
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => readFileSync(path.join(hub.projectDir, 'alpha.txt'), 'utf8')).toContain(label);
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `project-files-${label}`);

    await section(page, 'Git').click();
    await expect(gitBody(page)).toContainText('work');
    await expect(gitBody(page)).toContainText('zzz.txt');
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `project-git-${label}`);
    await page.reload();
    await expect(gitBody(page)).toContainText('zzz.txt');

    await gitBody(page).getByRole('button', { name: /zzz\.txt/ }).click();
    await expect(page.getByRole('tab', { name: /^差分/ })).toBeVisible();
    await page.getByRole('tab', { name: 'chat', exact: true }).click();
    await page.getByRole('button', { name: 'この場所でスレッドを始める' }).filter({ visible: true }).click();
    const form = page.locator('.new-thread').filter({ visible: true });
    await expect(form.getByRole('textbox')).toBeVisible();
    await expect(form.getByRole('combobox', { name: 'フォルダー' })).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `project-new-thread-${label}`);
  });
}

test.describe('by touch', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 720 } });

  test('a row of the changes that moves under the finger is not opened for another', async ({ page }) => {
    write('new.txt', 'untracked\n');
    await openProject(page);
    await section(page, 'Git').tap();
    const row = (name: string) => gitBody(page).getByRole('button', { name });
    await expect(row('new.txt')).toBeVisible();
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
    await page.getByRole('button', { name: '読み直す' }).tap();
    await expect.poll(() => fetched).toBeGreaterThanOrEqual(1);

    const box = (await row('new.txt').boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    release();
    await expect(row('aab.txt')).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await expect(page.getByRole('tab', { name: /^差分/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /new\.txt/ }).filter({ visible: true }).last()).toBeVisible();
  });
});
