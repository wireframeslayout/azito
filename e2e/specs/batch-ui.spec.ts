// The screens of a batch of sub-threads, on a real hub with a scripted `claude` (fixtures/batch.ts), at a desktop's width
// and by touch on a phone: the progress of each, a confirmation opened from its row, a sub-thread's head, one that stopped
// skipped with what waits for it, and stopping the batch.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startBatchHub } from '../fixtures/batch';

test.use({ serviceWorkers: 'block', actionTimeout: 20_000 });

/** Where pictures of the screens are put, when asked for. */
const SHOTS = process.env.BATCH_SHOTS;

let batch: Awaited<ReturnType<typeof startBatchHub>>;
test.beforeAll(async () => { batch = await startBatchHub(); });
test.afterAll(async () => { await batch.hub.stop(); });

async function openThread(page: Page, threadId: number): Promise<void> {
  await page.addInitScript(([token, id]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
    const tab = { id: `thread:${id}`, kind: 'thread', title: null, openerId: null, data: { threadId: Number(id) } };
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [tab], activeId: tab.id }));
  }, [batch.hub.harness.uiToken, String(threadId)] as const);
  await page.goto(batch.hub.harness.baseUrl);
}

/** From the activity of the thread: the thread has no conversation, only its run. */
async function openRun(page: Page, press: 'click' | 'tap' = 'click'): Promise<void> {
  await page.getByRole('button', { name: /^アクティビティ/ })[press]();
  await page.getByRole('button', { name: /^#1 ・/ })[press]();
}
const rowOf = (page: Page, threadId: number) => page.locator('.batch-run-item', { has: page.locator('.batch-run-item-number', { hasText: new RegExp(`^#${threadId}$`) }) });
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth
  && [...document.querySelectorAll('.workflow-tab, .action-detail')].every((element) => element.scrollWidth <= element.clientWidth));

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test.describe('at 1440px', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('follows three, opens a confirmation from its row, and heads a held sub-thread', async ({ page, context }) => {
    test.setTimeout(600_000);
    const { threadsOf, start, until, hub } = batch;
    const { parent, subs: [a, b, c] } = await threadsOf(['一覧の絞り込み', '並び順の保存', '絞り込みの試験']);
    const release = path.join(hub.harness.rootDir, 'release-ui');
    const runId = await start(parent, [
      { threadId: a, request: 'commit:shared.txt=from-a', after: [] },
      { threadId: b, request: 'commit:shared.txt=from-b', after: [] },
      { threadId: c, request: `commit:c.txt=c hold:${release}`, after: [a, b] },
    ], 'new');
    await openThread(page, parent);
    await openRun(page);

    await expect(rowOf(page, c)).toContainText(`#${a}, #${b} が終わってから`);
    const answer = rowOf(page, a).getByRole('button', { name: '答える', exact: true });
    await expect(answer).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.batch-counts [data-count="confirm"] .batch-count-value')).toHaveText('2', { timeout: 60_000 });
    // Both that could move wait for the person: said at the head of the run.
    await expect(page.locator('.workflow-run-head').getByRole('status')).toHaveText('あなたの答えを待っています（2 件）');
    await shot(page, '1440-asking');
    await answer.click();
    await expect(page.getByRole('button', { name: '送る' }).first()).toBeVisible();
    await page.goBack();

    await until(parent, runId, (run) => run.steps[0].items?.map((item) => item.state).join() === 'done,done,running');
    const sub = await context.newPage();
    await openThread(sub, c);
    await expect(sub.getByText('まとめ「batch」が進めています')).toBeVisible();
    await sub.getByRole('button', { name: 'スレッドのメニュー' }).click();
    await expect(sub.getByRole('menuitem', { name: 'ワークフローを始める（まとめが進めています）' })).toBeDisabled();
    await expect(sub.getByRole('menuitem', { name: /しまう（まとめが進めています）|アーカイブ.*（まとめが進めています）/ })).toBeDisabled();
    await sub.keyboard.press('Escape');
    await shot(sub, '1440-held-sub');
    // To the parent, with the batch's run in front.
    await sub.getByRole('button', { name: 'まとめを開く' }).click();
    await expect(sub.locator('.batch-run-item')).toHaveCount(3);
    await shot(sub, '1440-opened-batch');

    fs.writeFileSync(release, '');
    await until(parent, runId, (run) => run.status === 'review');
    // Told by the hub, without reading the page again.
    await expect(sub.getByText('まとめ「batch」が進めています')).toBeHidden();
    await expect(page.getByText('取り込み 3 件 ・ とばした 0 件')).toBeVisible();
    await expect(rowOf(page, a).locator('code')).toHaveText(/^[0-9a-f]{12}$/);
    expect(await noSideways(page)).toBe(true);
    await shot(page, '1440-finished');
  });

  test('says how many are at work before it stops, and goes on from there', async ({ page }) => {
    test.setTimeout(600_000);
    const { threadsOf, start, until, hub } = batch;
    const { parent, subs: [a, b] } = await threadsOf(['保存の形を決める', '移行を書く']);
    const release = path.join(hub.harness.rootDir, 'release-stop');
    const runId = await start(parent, [
      { threadId: a, request: `commit:d.txt=d hold:${release}`, after: [] },
      { threadId: b, request: 'commit:e.txt=e', after: [a] },
    ], 'new');
    await openThread(page, parent);
    await openRun(page);
    await until(parent, runId, (run) => run.steps[0].items?.[0].current?.label === 'work');
    await expect(rowOf(page, a)).toContainText('いま: work', { timeout: 60_000 });
    await page.getByRole('button', { name: '止める', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('動いているサブスレッド 1 件も止めます');
    await dialog.getByRole('button', { name: '止める' }).click();
    await expect(page.getByRole('button', { name: '続きから始める' })).toBeVisible({ timeout: 60_000 });
    await shot(page, '1440-stopped');
    await page.getByRole('button', { name: '続きから始める' }).click();
    const start_ = page.getByRole('dialog', { name: 'ワークフローを始める' });
    await expect(start_.getByRole('radio', { name: /前の続き/ })).toBeChecked();
    // The sub-threads of the batch before are chosen, with what they were asked.
    await expect(start_.locator('.batch-item[data-chosen]')).toHaveCount(2);
    await shot(page, '1440-resume');

    fs.writeFileSync(release, '');
    await start_.getByRole('textbox', { name: /^このまとめの依頼文/ }).fill('続きを進める');
    await start_.getByRole('button', { name: '始める', exact: true }).click();
    await expect(start_).toBeHidden();
    // The run that went on is the one in front, and comes to its end with both taken in.
    const runs = await hub.harness.api<Array<{ id: number }>>(`/tasks/${parent}/runs`);
    await until(parent, Math.max(...runs.map((run) => run.id)), (run) => run.status === 'review');
    await expect(page.getByText('取り込み 2 件 ・ とばした 0 件')).toBeVisible({ timeout: 30_000 });
    await shot(page, '1440-went-on');
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('skips the one that stopped together with what waits for it', async ({ page }) => {
    test.setTimeout(600_000);
    const { threadsOf, start, until, hub } = batch;
    const { parent, subs: [a, b] } = await threadsOf(['通知の設定を足す', '設定の画面を直す']);
    const runId = await start(parent, [
      { threadId: a, request: `commit:f.txt=f hold:${path.join(hub.harness.rootDir, 'never')}`, after: [] },
      { threadId: b, request: 'commit:g.txt=g', after: [a] },
    ], 'new');
    await openThread(page, parent);
    await openRun(page, 'tap');
    await until(parent, runId, (run) => run.steps[0].items?.[0].current?.label === 'work');
    await expect(rowOf(page, a)).toContainText('いま: work', { timeout: 60_000 });
    const child = await hub.harness.api<Array<{ id: number; engine: string }>>(`/tasks/${a}/runs`);
    await hub.harness.api(`/threads/${a}/workflow-runs/${child.at(-1)!.id}/stop`, { method: 'POST', body: '{}' });

    const answer = rowOf(page, a).getByRole('button', { name: '答える', exact: true });
    await expect(answer).toBeVisible({ timeout: 60_000 });
    await expect(rowOf(page, a)).toContainText('サブスレッドの側で実行を止めました。');
    for (const element of [answer, rowOf(page, a).locator('.batch-run-item-open')]) {
      expect((await element.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await noSideways(page)).toBe(true);
    await shot(page, '390-asking');
    await page.setViewportSize({ width: 320, height: 700 });
    // Nothing is cut off at the side either, however far down it is.
    for (const element of [page.getByRole('button', { name: '止める', exact: true }), answer]) {
      await expect.poll(async () => { const box = (await element.boundingBox())!; return box.x + box.width; }).toBeLessThanOrEqual(320);
    }
    expect(await noSideways(page)).toBe(true);
    await shot(page, '320-asking');
    await page.setViewportSize({ width: 390, height: 780 });

    // The next read puts the other row above the pressed one, and says something more above them all: the rows stay in their
    // order until the finger is lifted, but move down under it.
    await page.route(new RegExp(`/threads/${parent}/workflow-runs/\\d+$`), async (route) => {
      const response = await route.fetch();
      const run = await response.json() as { held: boolean; steps: Array<{ items: Array<Record<string, unknown>> }> };
      run.held = true;
      const [first, second] = run.steps[0].items;
      first.state = 'waiting';
      second.state = 'confirm';
      await route.fulfill({ response, json: run });
    });
    const pressed = rowOf(page, a).locator('.batch-run-item-open');
    const box = (await pressed.boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    const read = page.waitForResponse((res) => /\/workflow-runs\/\d+$/.test(res.url()));
    await hub.harness.api(`/threads/${parent}`, { method: 'PATCH', body: JSON.stringify({ title: 'batch（改）' }) });
    await read;
    await expect(page.locator('.batch-run-item-number').first()).toHaveText(`#${a}`);
    await expect.poll(async () => (await pressed.boundingBox())!.y).toBeGreaterThan(box.y);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // The sub-thread that was pressed is the one that opens.
    await expect(page.getByRole('heading', { name: new RegExp(`#${a}`) })).toBeVisible();
    // With its own run in front, also one that was stopped.
    await expect(page.locator('.workflow-run-head').getByRole('status')).toHaveText('止めました');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.getByRole('button', { name: 'まとめを開く' }).tap();

    await answer.tap();
    const choice = page.getByRole('radio', { name: /^頼っているものも一緒にとばす/ });
    await expect(choice).toBeVisible();
    await expect(page.getByText('これと、これを待つ 1 件を取り込まずに先へ進みます。')).toBeVisible();
    expect(await noSideways(page)).toBe(true);
    await shot(page, '390-detail');
    await choice.tap();
    await page.getByRole('button', { name: '送る' }).tap();
    await until(parent, runId, (run) => run.status === 'review');
    await expect(page.getByText('済みました')).toBeVisible();
    // Back to the thread as the person does: a phone has no row of the screen's tabs, "‹" goes back screen by screen.
    const taken = page.getByText('取り込み 0 件 ・ とばした 2 件');
    await expect(async () => {
      if (await taken.isHidden()) await page.locator('[data-mobile-back]').filter({ visible: true }).tap({ timeout: 2_000 });
      await expect(taken).toBeVisible({ timeout: 3_000 });
    }).toPass();
    await expect(page.getByText('取り込み 0 件 ・ とばした 2 件')).toBeVisible({ timeout: 30_000 });
    await shot(page, '390-finished');
  });
});
