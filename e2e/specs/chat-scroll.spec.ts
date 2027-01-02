// 長い会話のチャットを開いたとき、初期表示が最新メッセージの位置から始まることを検証する。
// 以前は rAF の1回きりスクロール + content-visibility の仮高さ（200px）のせいで、実高さ確定前に
// スクロールが空振りして途中で止まっていた。

import { test, expect, type Harness } from '../fixtures/test';
import type { Locator, Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createTranscriptFixture } from '../fixtures/transcript';

test.use({ serviceWorkers: 'block' });

const TMUX_SESSION = 'e2e-scroll';
const NEAR_BOTTOM_PX = 80;
const SETTLE_BUDGET_MS = 10_000;

async function visibleAnchor(log: Locator): Promise<{ uuid: string; blockIndex: number; top: number }> {
  return log.evaluate((element): { uuid: string; blockIndex: number; top: number } => {
    const bounds = element.getBoundingClientRect();
    const xs = [0.25, 0.5, 0.75].map((part) => bounds.left + bounds.width * part);
    let row: HTMLElement | null = null;
    for (let y = bounds.top + 2; y < bounds.bottom - 2; y += 8) {
      for (const x of xs) {
        const hit = document.elementsFromPoint(x, y).find((candidate) => element.contains(candidate));
        const found = hit?.closest<HTMLElement>('[data-transcript-entry][data-transcript-block-index]') ?? null;
        if (!found) continue;
        const rect = found.getBoundingClientRect();
        if (rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
        if (!row || rect.top < row.getBoundingClientRect().top) row = found;
      }
      if (row && row.getBoundingClientRect().top <= y) break;
    }
    if (!row) throw new Error('No visible transcript row can be used as an anchor');
    if (!row.dataset.transcriptEntry) throw new Error('Visible row has no stable marker');
    return { uuid: row.dataset.transcriptEntry, blockIndex: Number(row.dataset.transcriptBlockIndex), top: row.getBoundingClientRect().top };
  });
}

test('長い会話のチャットは最新メッセージの位置から表示される', async ({ app, harness }) => {
  const label = 'e2e-scroll';
  const projectId = await harness.createProject('e2e-chat-scroll');

  const agent = await harness.startFakeAgent(TMUX_SESSION, 'scroll', { supervised: false });
  const fixture = createTranscriptFixture(harness.claudeConfigDir, '-e2e-scroll');
  const marker = fixture.writeLongConversation(40, 80);
  const windowId = await harness.registerAgentWindow(projectId, agent.target, { label, agentSessionId: fixture.sessionId });

  await app.setViewportSize({ width: 1280, height: 800 });
  await app.addInitScript(([id]) => {
    localStorage.setItem(`azito.windowView.${id}`, 'chat');
  }, [windowId]);

  await app.goto(`${harness.baseUrl}/workspace/${projectId}`);
  await app.getByPlaceholder('タイトル・ID・ブランチで検索…').fill(label);
  await app.locator('.row-hover').filter({ hasText: label }).first().click();

  const log = app.getByRole('region', { name: '会話ログ' });
  await expect(log).toBeVisible();

  await expect.poll(
    () => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    { timeout: SETTLE_BUDGET_MS },
  ).toBeLessThan(NEAR_BOTTOM_PX);
  await expect(app.getByText(marker)).toBeVisible();

  await harness.deleteWindow(windowId);
});

async function verifyOlderPageAnchor(app: Page, harness: Harness, width: number, touch: boolean): Promise<void> {
  const projectId = await harness.createProject(`e2e-chat-scroll-anchor-${width}`);
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: harness.rootDir }) });
  await harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', path: harness.rootDir }) });
  const chat = await harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', cwd: harness.rootDir }) });
  const marker = `e2e-anchor-${randomUUID()}`;
  const entry = (turn: number, role: 'user' | 'assistant') => ({
    uuid: `anchor-${turn}-${role}`,
    type: role,
    timestamp: new Date(Date.UTC(2025, 0, 1, 0, turn % 24)).toISOString(),
    blocks: role === 'user' ? [{ kind: 'text', text: `question ${turn}` }] : [{ kind: 'text', text: turn === 968 ? '' : `answer ${turn}` }, { kind: 'text', text: `${turn === 968 ? marker : `e2e-anchor-line-${turn}`}\n\n\`\`\`ts\n${Array.from({ length: 12 }, (_, line) => `const value${line} = ${turn};`).join('\n')}\n\`\`\`\n\n| turn | value |\n| --- | --- |\n| ${turn} | anchor |` },
      ...(role === 'assistant' && turn % 2 === 0 ? [{ kind: 'media', mediaId: `anchor-image-${turn}`, mediaType: 'image/png', size: 68, name: 'anchor.png', state: 'ready' }] : [])],
  });
  const pageEntries = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => {
    const turn = from + index;
    return [entry(turn, 'user'), entry(turn, 'assistant')];
  }).flat();
  const releasePages: Array<() => void> = [];
  let olderPages = 0;
  await app.route(/\/api\/sessions\/\d+\/transcript/, async (route) => {
    const url = new URL(route.request().url());
    if (!url.searchParams.has('before')) {
      await route.fulfill({ json: { entries: [entry(968, 'assistant'), ...pageEntries(969, 1_000)], nextOffset: 2_000, truncated: false, startOffset: 1_936, hasOlder: true } });
      return;
    }
    if (url.searchParams.has('before')) {
      const before = Number(url.searchParams.get('before'));
      const turnBefore = Math.floor(before / 2);
      const from = Math.max(0, turnBefore - 1);
      olderPages += 1;
      await new Promise<void>((resolve) => {
        releasePages.push(resolve);
      });
      await route.fulfill({ json: { entries: pageEntries(from, turnBefore), prevOffset: from * 2, hasOlder: from > 0 } });
      return;
    }
    await route.continue();
  });
  await app.route('**/api/sessions/*/media-url?*', async (route) => route.fulfill({ json: { url: '/e2e-anchor-image' } }));
  await app.route('**/e2e-anchor-image', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l0cAAAAASUVORK5CYII=', 'base64') });
  });

  await app.setViewportSize({ width, height: touch ? 844 : 900 });
  await app.goto(`${harness.baseUrl}/workspace/${projectId}?chat=${chat.id}`);
  const log = app.getByRole('region', { name: '会話ログ' });
  await expect(log).toBeVisible();
  await expect(app.getByText(marker)).toBeVisible();
  await log.hover();
  await app.mouse.wheel(0, -20_000);
  await expect.poll(() => olderPages).toBe(1);
  await app.mouse.wheel(0, 180);

  let anchor = await visibleAnchor(log);
  if (anchor.uuid !== 'anchor-968-assistant' || anchor.blockIndex !== 1) {
    throw new Error(`Expected the second block of the boundary reply, got ${anchor.uuid} block ${anchor.blockIndex}`);
  }
  for (let page = 0; page < 3; page += 1) {
    const response = app.waitForResponse((candidate) => candidate.url().includes('/transcript?') && new URL(candidate.url()).searchParams.has('before'));
    const delayedImage = page === 1
      ? app.waitForResponse((candidate) => candidate.url().endsWith('/e2e-anchor-image'))
      : null;
    releasePages.shift()?.();
    await response;
    if (delayedImage) await delayedImage;
    const row = log.locator(`[data-transcript-entry="${anchor.uuid}"][data-transcript-block-index="${anchor.blockIndex}"]`).first();
    await expect(row).toBeVisible();
    await expect.poll(async () => row.evaluate((element, top) => Math.abs(element.getBoundingClientRect().top - top), anchor.top), { timeout: 10_000 })
      .toBeLessThanOrEqual(2);
    if (page === 0) {
      // Keep scrolling upward while the five-second prepend anchor is still being followed.
      for (let step = 0; step < 6; step += 1) {
        await app.mouse.wheel(0, -300);
        const scrolledAnchor = await visibleAnchor(log);
        const scrolledRow = log.locator(`[data-transcript-entry="${scrolledAnchor.uuid}"][data-transcript-block-index="${scrolledAnchor.blockIndex}"]`).first();
        await app.waitForTimeout(500);
        const movement = await scrolledRow.evaluate((element, top) => Math.abs(element.getBoundingClientRect().top - top), scrolledAnchor.top);
        expect(movement, `tracked row moved ${movement}px at scroll ${step}`).toBeLessThanOrEqual(2);
      }
      anchor = await visibleAnchor(log);
    }
    if (page < 2) {
      await log.evaluate((element) => {
        element.scrollTop = 0;
        element.dispatchEvent(new Event('scroll', { bubbles: true }));
      });
      await expect.poll(() => olderPages).toBe(page + 2);
      anchor = await visibleAnchor(log);
    }
  }

}

async function verifyToolBoundaryAnchor(app: Page, harness: Harness, width: number): Promise<void> {
  const projectId = await harness.createProject(`e2e-chat-scroll-tool-boundary-${width}`);
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: harness.rootDir }) });
  await harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', path: harness.rootDir }) });
  const chat = await harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', cwd: harness.rootDir }) });
  const timestamp = new Date('2025-01-01T00:00:00.000Z').toISOString();
  const tool = (uuid: string) => ({
    uuid, type: 'tool', timestamp,
    blocks: [{ kind: 'tool_use', name: 'Bash', input: 'echo boundary', truncated: false }],
  });
  const target = { uuid: 'tool-boundary-target', type: 'assistant', timestamp, blocks: [{ kind: 'text', text: 'Visible row after the tool run' }] };
  const entries = [tool('tool-boundary-current'), target, ...Array.from({ length: 30 }, (_, index) => ({
    uuid: `tool-boundary-following-${index}`, type: index % 2 === 0 ? 'user' : 'assistant', timestamp,
    blocks: [{ kind: 'text', text: `following row ${index}` }],
  }))];
  let releaseOlder!: () => void;
  let olderStarted!: () => void;
  const olderGate = new Promise<void>((resolve) => { releaseOlder = resolve; });
  const olderRequest = new Promise<void>((resolve) => { olderStarted = resolve; });
  await app.route(new RegExp(`/api/sessions/${chat.id}/transcript(?:\\?.*)?$`), async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('before')) {
      olderStarted();
      await olderGate;
      await route.fulfill({ json: { entries: [tool('tool-boundary-older')], prevOffset: 0, hasOlder: false } });
      return;
    }
    if (url.searchParams.has('offset')) {
      await route.fulfill({ json: { entries: [], nextOffset: 100, startOffset: 20, hasOlder: true } });
      return;
    }
    await route.fulfill({ json: { entries, nextOffset: 100, truncated: false, startOffset: 20, hasOlder: true } });
  });

  await app.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await app.goto(`${harness.baseUrl}/workspace/${projectId}?chat=${chat.id}`);
  const log = app.getByRole('region', { name: '会話ログ' });
  await expect(log).toBeVisible();
  await expect(app.getByText('following row 29')).toBeVisible();
  await log.hover();
  await app.mouse.wheel(0, -20_000);
  await olderRequest;
  const targetRow = log.locator('[data-transcript-entry="tool-boundary-target"][data-transcript-block-index="0"]').first();
  await expect(targetRow).toBeVisible();
  const targetTop = await targetRow.evaluate((element) => element.getBoundingClientRect().top);
  const olderResponse = app.waitForResponse((response) => response.url().includes('/transcript?') && new URL(response.url()).searchParams.has('before'));
  releaseOlder();
  await olderResponse;
  await expect.poll(() => targetRow.evaluate((element, top) => Math.abs(element.getBoundingClientRect().top - top), targetTop), { timeout: 10_000 })
    .toBeLessThanOrEqual(2);
  const toolRun = log.locator('details.tool-run').first();
  await expect(toolRun).toBeVisible();
  await toolRun.locator('summary').click();
  await expect.poll(() => targetRow.evaluate((element, top) => Math.abs(element.getBoundingClientRect().top - top), targetTop), { timeout: 2_000 })
    .toBeLessThanOrEqual(2);
}

async function verifyLatestAfterPrepend(app: Page, harness: Harness, width: number, delayMs: number): Promise<void> {
  const projectId = await harness.createProject(`e2e-chat-scroll-latest-${width}-${delayMs}`);
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: harness.rootDir }) });
  await harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', path: harness.rootDir }) });
  const chat = await harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', cwd: harness.rootDir }) });
  const timestamp = new Date('2025-01-01T00:00:00.000Z').toISOString();
  const entries = Array.from({ length: 40 }, (_, turn) => [
    { uuid: `latest-user-${turn}`, type: 'user', timestamp, blocks: [{ kind: 'text', text: `question ${turn}` }] },
    { uuid: `latest-assistant-${turn}`, type: 'assistant', timestamp, blocks: [{ kind: 'text', text: `answer ${turn}\n${'content line\n'.repeat(12)}` }] },
  ]).flat();
  let releaseOlder!: () => void;
  let startOlder!: () => void;
  let releasePoll!: () => void;
  let startPoll!: () => void;
  const olderGate = new Promise<void>((resolve) => { releaseOlder = resolve; });
  const pollGate = new Promise<void>((resolve) => { releasePoll = resolve; });
  const olderStarted = new Promise<void>((resolve) => { startOlder = resolve; });
  const pollStarted = new Promise<void>((resolve) => { startPoll = resolve; });
  await app.route(new RegExp(`/api/sessions/${chat.id}/transcript(?:\\?.*)?$`), async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('before')) {
      startOlder();
      await olderGate;
      await route.fulfill({ json: { entries: [{ uuid: 'latest-older', type: 'assistant', timestamp, blocks: [{ kind: 'text', text: 'older entry' }] }], prevOffset: 0, hasOlder: false } });
      return;
    }
    if (url.searchParams.has('offset')) {
      startPoll();
      await pollGate;
      await route.fulfill({ json: { entries: [{
        uuid: 'latest-arrived', type: 'assistant', timestamp,
        blocks: [{ kind: 'text', text: `e2e-arrived-after-jump\n${'late content line that changes the rendered height\n'.repeat(100)}` }],
      }], nextOffset: 401, startOffset: 0, hasOlder: false } });
      return;
    }
    await route.fulfill({ json: { entries, nextOffset: 400, truncated: false, startOffset: 80, hasOlder: true } });
  });
  await app.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await app.goto(`${harness.baseUrl}/workspace/${projectId}?chat=${chat.id}`);
  const log = app.getByRole('region', { name: '会話ログ' });
  await expect(log).toBeVisible();
  await expect(app.getByText('question 39')).toBeVisible();
  await pollStarted;
  await log.hover();
  await app.mouse.wheel(0, -20_000);
  await olderStarted;
  const olderResponse = app.waitForResponse((response) => response.url().includes('/transcript?') && new URL(response.url()).searchParams.has('before'));
  releasePoll();
  await expect(app.getByRole('button', { name: /新着/ })).toBeVisible();
  releaseOlder();
  await olderResponse;
  await app.waitForTimeout(delayMs);
  const previousHeight = await log.evaluate((element) => element.scrollHeight);
  await app.getByRole('button', { name: /新着/ }).click();
  await expect(app.getByText('e2e-arrived-after-jump')).toBeVisible();
  await expect.poll(() => log.evaluate((element, before) => Math.abs(element.scrollHeight - before), previousHeight), { timeout: 1_000 }).toBeGreaterThan(50);
  await expect.poll(() => log.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight), { timeout: 1_000 })
    .toBeLessThan(80);
}

test('古い範囲を読む間、画面内の会話行は同じ位置に残る（1440px）', async ({ app, harness }) => {
  test.setTimeout(60_000);
  await verifyOlderPageAnchor(app, harness, 1440, false);
});

test.describe('390px touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('古い範囲を読む間も指のスクロールを保って行を残す', async ({ app, harness }) => {
    test.setTimeout(60_000);
    await verifyOlderPageAnchor(app, harness, 390, true);
  });
});

test('ツール行が折りたたまれたとき次の表示行を基準にする（1440px・390px）', async ({ app, harness }) => {
  test.setTimeout(60_000);
  await verifyToolBoundaryAnchor(app, harness, 1440);
  await verifyToolBoundaryAnchor(app, harness, 390);
});

test('履歴読込後に最新へ戻り、新着の高さ変化後も末尾を保つ', async ({ app, harness }) => {
  test.setTimeout(90_000);
  for (const width of [1440, 390]) {
    for (const delay of [200, 500]) await verifyLatestAfterPrepend(app, harness, width, delay);
  }
});

async function measureTranscriptScreen(app: Page, harness: Harness, width: number, feeds: Map<number, unknown>): Promise<{ max: number; mean: number }> {
  const projectId = await harness.createProject(`e2e-chat-scroll-lazy-${width}`);
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: harness.rootDir }) });
  await harness.api('/sessions/trust', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', path: harness.rootDir }) });
  const chat = await harness.api<{ id: number }>('/sessions', { method: 'POST', body: JSON.stringify({ projectId, serverName: 'local', cwd: harness.rootDir }) });
  const entries = Array.from({ length: 200 }, (_, turn) => {
    const timestamp = new Date(Date.UTC(2025, 0, 1, 0, turn % 24)).toISOString();
    const text = turn % 3 === 0
      ? `Short answer ${turn}`
      : turn % 3 === 1
        ? `Long answer ${turn}\n\n\`\`\`ts\n${Array.from({ length: 18 }, (_, line) => `const value${line} = ${turn};`).join('\n')}\n\`\`\``
        : `Table answer ${turn}\n\n| item | value |\n| --- | --- |\n${Array.from({ length: 10 }, (_, line) => `| row ${line} | ${turn}-${line} |`).join('\n')}`;
    return [
      { uuid: `lazy-${turn}-user`, type: 'user', timestamp, blocks: [{ kind: 'text', text: `question ${turn}` }] },
      { uuid: `lazy-${turn}-assistant`, type: 'assistant', timestamp, blocks: [{ kind: 'text', text }] },
    ];
  }).flat();
  feeds.set(chat.id, { entries, nextOffset: 400, truncated: false, startOffset: 0, hasOlder: false });
  await app.setViewportSize({ width, height: 900 });
  await app.goto(`${harness.baseUrl}/workspace/${projectId}?chat=${chat.id}`);
  const log = app.getByRole('region', { name: '会話ログ' });
  await expect(log).toBeVisible();
  await expect(app.getByText('question 199')).toBeVisible();
  await log.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await log.hover();

  const movements: number[] = [];
  for (let step = 0; step < 30; step += 1) {
    await app.mouse.wheel(0, -300);
    const anchor = await visibleAnchor(log);
    const row = log.locator(`[data-transcript-entry="${anchor.uuid}"][data-transcript-block-index="${anchor.blockIndex}"]`).first();
    await app.waitForTimeout(500);
    movements.push(Math.abs(await row.evaluate((element, top) => element.getBoundingClientRect().top - top, anchor.top)));
  }
  return { max: Math.max(...movements), mean: movements.reduce((sum, value) => sum + value, 0) / movements.length };
}

test('実際のTranscriptLogで200往復を上へ読む間の行移動量を測る', async ({ app, harness }) => {
  test.setTimeout(180_000);
  const feeds = new Map<number, unknown>();
  await app.route(/\/api\/sessions\/(\d+)\/transcript/, (route) => {
    const url = new URL(route.request().url());
    const sessionId = Number(url.pathname.split('/')[3]);
    const feed = feeds.get(sessionId);
    if (url.searchParams.has('offset')) return route.fulfill({ json: { entries: [], nextOffset: 400, startOffset: 0, hasOlder: false } });
    return feed ? route.fulfill({ json: feed }) : route.continue();
  });
  const results: Record<string, { max: number; mean: number }> = {
    '1440px': await measureTranscriptScreen(app, harness, 1440, feeds),
    '390px': await measureTranscriptScreen(app, harness, 390, feeds),
  };
  console.log(`lazy-scroll-row-movement-px ${JSON.stringify(results)}`);
  expect(results['1440px'].max).toBeLessThanOrEqual(2);
  expect(results['390px'].max).toBeLessThanOrEqual(2);
});
