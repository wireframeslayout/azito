// The tab of a project on the new screen: from the list of projects to a file, to Git and its diff, and to a new thread.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
    if (label === 'phone') {
      // No row of the screen's tabs: "‹" goes back to where the diff was opened from.
      await expect(page.locator('.mobile-back-bar')).toContainText('差分');
      await page.locator('[data-mobile-back]').filter({ visible: true }).click();
    } else {
      await expect(page.getByRole('tab', { name: /^差分/ })).toBeVisible();
      await page.getByRole('tab', { name: 'chat', exact: true }).click();
    }
    await page.getByRole('button', { name: 'この場所でスレッドを始める' }).filter({ visible: true }).click();
    const form = page.locator('.new-thread').filter({ visible: true });
    await expect(form.getByRole('textbox')).toBeVisible();
    await expect(form.getByRole('combobox', { name: 'フォルダー' })).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `project-new-thread-${label}`);
  });
}

const workflowFile = (name: string, label: string) => {
  const dir = path.join(hub.harness.dataDir, 'workflows');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${name}.toml`), `name = "${name}"\nlabel = "${label}"\n\n[[steps]]\nid = "plan"\nskill = "planning-default"\n`);
};

const propose = (pageId: string, title: string, body: string, version?: string) => hub.harness.api<{ proposalId: number }>('/wiki/proposals', {
  method: 'POST',
  body: JSON.stringify({
    scope: { type: 'project', projectId: hub.projectId }, pageId, title, body, kind: 'fact', source: 'e2e', conflict: 'none', autoApply: false,
    provenance: { by: 'Claude', source: 'e2e' }, ...(version !== undefined && { baseVersion: version }),
  }),
});

for (const [label, viewport] of [['wide', { width: 1440, height: 800 }], ['phone', { width: 390, height: 720 }]] as const) {
  test(`the wiki is edited, a proposal applied and a workflow looked at (${label})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const title = `Ports ${label}`;
    const { proposalId } = await propose(`ports-${label}`, title, 'listen on 3001');
    await hub.harness.api(`/wiki/proposals/${proposalId}/apply`, { method: 'POST', body: JSON.stringify({ revision: 1 }) });
    await openProject(page);
    await section(page, 'Wiki').click();
    const wiki = page.locator('.project-wiki').filter({ visible: true });
    await wiki.getByRole('button', { name: new RegExp(title) }).click();
    await wiki.getByRole('button', { name: '編集' }).click();
    await wiki.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' and 5173');
    await section(page, 'ファイル').click();
    await section(page, 'Wiki').click();
    await expect(wiki.locator('.cm-content')).toContainText('and 5173');
    await wiki.getByRole('button', { name: '保存' }).click();
    await expect(wiki.locator('article')).toContainText('and 5173');
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `project-wiki-${label}`);

    const { version } = await hub.harness.api<{ version: string }>(`/wiki/pages/ports-${label}?projectId=${hub.projectId}`);
    await propose(`ports-${label}`, title, 'listen on 3001 and 9000', version);
    // Read again when seen again.
    await section(page, 'ファイル').click();
    await section(page, 'Wiki').click();
    await wiki.getByRole('tab', { name: '提案 1' }).click();
    await wiki.locator('[data-card-head]').click();
    await page.reload();
    await expect(wiki.getByRole('list', { name: '差分' })).toBeVisible();
    await wiki.getByRole('button', { name: '反映', exact: true }).click();
    await expect(wiki.getByText('判断待ちはありません')).toBeVisible();

    await section(page, 'ワークフロー').click();
    const shown = page.locator('.list-detail').filter({ visible: true });
    await shown.getByRole('button', { name: /開発の標準/ }).click();
    await expect(shown.getByRole('list', { name: 'ステップ' })).toContainText('planning-default');
    await expect(shown.getByLabel('定義の文（TOML）')).toContainText('dev-standard');
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `project-workflow-${label}`);
    if (label === 'phone') {
      await shown.getByRole('button', { name: /に戻る|へ戻る/ }).click();
      await expect(shown.getByRole('button', { name: /開発の標準/ })).toBeFocused();
    }
    await section(page, 'スキル').click();
    await shown.getByRole('button', { name: /planning-default/ }).click();
    await expect(shown.getByRole('heading', { name: '使っているワークフロー' })).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `project-skill-${label}`);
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

    await expect(page.locator('.mobile-back-bar')).toContainText('差分');
    await expect(page.getByRole('button', { name: /new\.txt/ }).filter({ visible: true }).last()).toBeVisible();
  });

  test('"back" asks before what is written in a wiki page is lost', async ({ page }) => {
    await openProject(page);
    await section(page, 'Wiki').tap();
    const wiki = page.locator('.project-wiki').filter({ visible: true });
    await wiki.getByRole('button', { name: '新規ページ' }).first().tap();
    await wiki.locator('.cm-content').tap();
    await page.keyboard.type('not saved yet');
    const question = page.getByRole('alertdialog');

    await page.goBack();
    await expect(question).toBeVisible();
    await page.goBack();
    await expect(question).toBeHidden();
    await expect(wiki.locator('.cm-content')).toContainText('not saved yet');

    await page.goBack();
    await question.getByRole('button', { name: '破棄', exact: true }).tap();
    await expect(wiki.getByRole('tab', { name: 'ページ' })).toBeVisible();
  });

  test('a workflow pressed while the list is read again is the one that opens', async ({ page }) => {
    workflowFile('middle', 'Middle flow');
    await openProject(page);
    await section(page, 'ワークフロー').tap();
    const row = (name: string) => page.locator('.list-detail-list').filter({ visible: true }).getByRole('button', { name: new RegExp(name) });
    await expect(row('Middle flow')).toBeVisible();
    await section(page, 'ファイル').tap();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let fetched = 0;
    await page.route(/\/api\/workflows\?/, async (route) => {
      const response = await route.fetch();
      fetched += 1;
      await held;
      await route.fulfill({ response });
    });
    workflowFile('aaa', 'Above flow');
    await section(page, 'ワークフロー').tap();
    await expect.poll(() => fetched).toBeGreaterThanOrEqual(1);

    const box = (await row('Middle flow').boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    release();
    await expect(row('Above flow')).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await expect(page.getByRole('heading', { name: 'Middle flow' })).toBeVisible();
  });
});
