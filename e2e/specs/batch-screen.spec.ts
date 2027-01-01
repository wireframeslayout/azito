// A batch from the screen of a thread, wide and on a phone: issues and a sub-thread are chosen, ordered, checked and
// started, the run is stopped and gone on with, through a real hub with a scripted `claude`. The issues are made up
// (the browser answers for the provider).
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { answerWaiting, setUpBatch } from '../fixtures/batch';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

let hub: ChatHub;
const get = <T,>(url: string) => hub.harness.api<T>(url);
const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
const release = (name: string) => path.join(hub.harness.rootDir, `release-${name}`);

interface Progress { status: string; steps: Array<{ items?: Array<{ state: string }> }> }

test.beforeAll(async () => {
  hub = await startChatHub();
  await setUpBatch(hub);
  await post(`/projects/${hub.projectId}/repositories`, { url: 'https://github.com/acme/app.git', provider: 'github', owner: 'acme', repo_name: 'app' });
});
test.afterAll(async () => { await hub.stop(); });

const issue = (number: number, title: string, body: string) => ({
  number, title, body, state: 'open', labels: [], user: { login: 'someone', avatarUrl: '', id: 1 }, viaApp: false,
  fromElsewhere: false, isPullRequest: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  htmlUrl: `https://github.com/acme/app/issues/${number}`,
});

async function openThread(page: Page, threadId: number): Promise<void> {
  await page.addInitScript(([token, id]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    const tab = { id: `thread:${id}`, kind: 'thread', title: null, openerId: null, data: { threadId: Number(id) } };
    if (!localStorage.getItem('azito.frame.next.tabs')) {
      localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
    }
  }, [hub.harness.uiToken, String(threadId)] as const);
  await page.goto(hub.harness.baseUrl);
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'ワークフローを始める' });
const card = (page: Page, title: string) => dialog(page).locator('.batch-item').filter({ has: page.locator('.batch-item-title', { hasText: title }) });

async function openDialog(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'スレッドのメニュー' }).click();
  await page.getByRole('menuitem', { name: 'ワークフローを始める' }).or(page.getByRole('button', { name: 'ワークフローを始める' })).click();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole('combobox', { name: 'ワークフロー' }).selectOption('e2e-batch');
}

const narrow = (element: Locator) => element.evaluate((node) => node.scrollWidth <= node.clientWidth);

async function readOutsideTexts(page: Page, count: number): Promise<void> {
  const boxes = dialog(page).getByRole('checkbox', { name: /内容を確かめました/ });
  await expect(boxes).toHaveCount(count);
  for (const box of await boxes.all()) await box.check();
}

const latestRun = async (threadId: number) => (
  Math.max(...(await get<Array<{ id: number }>>(`/tasks/${threadId}/runs`)).map((run) => run.id))
);
async function statesUntil(threadId: number, met: (run: Progress, states: string) => boolean): Promise<string> {
  const answered: string[] = [];
  const deadline = Date.now() + 200_000;
  for (;;) {
    const run = await get<Progress>(`/threads/${threadId}/workflow-runs/${await latestRun(threadId)}`);
    const states = run.steps[0].items?.map((item) => item.state).join() ?? '';
    if (met(run, states)) return states;
    if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(run)}`);
    await answerWaiting(hub, answered);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

for (const [width, height, touch] of [[1440, 900, false], [390, 780, true]] as const) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });

    test('chooses two issues and a sub-thread, orders them, checks, starts, stops and goes on', async ({ page }) => {
      test.setTimeout(600_000);
      const { id: parent } = await post<{ id: number }>('/threads', { title: `まとめ ${width}`, projectId: hub.projectId });
      const { id: own } = await post<{ id: number }>(`/threads/${parent}/subthreads`, { title: '手元の作業' });
      await hub.harness.api(`/tasks/${own}`, { method: 'PUT', body: JSON.stringify({ description: `commit:own-${width}.txt=own` }) });
      const issues = [
        issue(width + 1, '外のイシュー甲', `commit:a-${width}.txt=a`),
        issue(width + 2, '外のイシュー乙', `commit:b-${width}.txt=b hold:${release(String(width))}`),
      ];
      await page.route(/\/api\/projects\/\d+\/remote-issues\?/, (route) => route.fulfill({
        json: { issues, page: 1, hasMore: false, perPage: 20, notModified: false },
      }));
      await openThread(page, parent);
      await openDialog(page);

      await dialog(page).getByRole('button', { name: 'イシューから加える' }).click();
      const picker = page.getByRole('dialog', { name: 'イシューから加える' });
      for (const each of issues) await picker.getByRole('checkbox', { name: new RegExp(each.title) }).check();
      await picker.getByRole('button', { name: '加える（2 件）' }).click();
      await expect(picker).toBeHidden();
      await card(page, '手元の作業').locator('.batch-item-choice input').check();
      await expect(dialog(page).locator('.batch-item[data-chosen]')).toHaveCount(3);

      // Issue B after issue A, and the own one after issue B.
      for (const [title, after] of [['外のイシュー乙', '外のイシュー甲'], ['手元の作業', '外のイシュー乙']]) {
        await card(page, title).getByRole('button', { name: /依頼文と順番/ }).click();
        await card(page, title).getByRole('checkbox', { name: after }).check();
      }
      await expect(dialog(page).getByRole('list', { name: '順番の指定' }).getByRole('listitem')).toHaveCount(3);
      await dialog(page).getByRole('textbox', { name: /^このまとめの依頼文/ }).fill('まとめて進める');
      await expect(dialog(page).getByRole('button', { name: '始める', exact: true })).toBeDisabled();
      await readOutsideTexts(page, 2);
      expect(await narrow(dialog(page))).toBe(true);
      await dialog(page).getByRole('button', { name: '始める', exact: true }).click();
      await expect(dialog(page)).toBeHidden();

      // `running` is said from before the sub-thread's run is made: stopped only once its work is with `claude`.
      await statesUntil(parent, (_run, states) => states === 'waiting,done,running' && hub.heard('phase:impl', release(String(width))));
      await post(`/threads/${parent}/workflow-runs/${await latestRun(parent)}/stop`, {});
      fs.writeFileSync(release(String(width)), '');

      await openDialog(page);
      await dialog(page).getByRole('textbox', { name: /^このまとめの依頼文/ }).fill('続きを進める');
      await dialog(page).getByRole('radio', { name: /前の続き/ }).check();
      await expect(card(page, '外のイシュー甲').getByText('引き継ぐ（済み）')).toBeVisible();
      await expect(dialog(page).locator('.batch-item[data-chosen]')).toHaveCount(3);
      // The carried one is not run again: only the other one's outside text is to be read.
      await readOutsideTexts(page, 1);
      await dialog(page).getByRole('button', { name: '始める', exact: true }).click();
      await expect(dialog(page)).toBeHidden();
      await statesUntil(parent, (run) => run.status === 'review');
    });
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('takes the tap for the row it began on, though one above grows', async ({ page }) => {
    const { id: parent } = await post<{ id: number }>('/threads', { title: '押している間', projectId: hub.projectId });
    const ids: number[] = [];
    for (const title of ['一つ目', '二つ目', '三つ目']) ids.push((await post<{ id: number }>(`/threads/${parent}/subthreads`, { title })).id);
    await openThread(page, parent);
    await openDialog(page);
    // Once the first preview has been drawn, nothing grows by itself.
    await expect(dialog(page).getByRole('group', { name: '動く内容' })).toBeVisible();
    await expect(dialog(page).getByText('依頼文を書くと始められます。')).toBeVisible();
    const second = card(page, '二つ目').locator('.batch-item-choice');
    await second.scrollIntoViewIfNeeded();
    const box = (await second.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const finger = await page.context().newCDPSession(page);
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    const read = page.waitForResponse((res) => res.url().endsWith('/batch-candidates'));
    // The first one says why it cannot be chosen any more, which would move the rows below it down.
    await post(`/threads/${ids[0]}/archive`, {});
    await read;
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(card(page, '二つ目').locator('input[type="checkbox"]').first()).toBeChecked();
    await expect(card(page, '三つ目').locator('input[type="checkbox"]').first()).not.toBeChecked();
    await expect(card(page, '一つ目').getByText('しまわれています。', { exact: false })).toBeVisible();
    expect(await narrow(dialog(page))).toBe(true);
  });
});
