// A terminal inside a thread of the new screen: one connection for a terminal however many places show it, at the size of
// the place that does. Real hub, real tmux of its own, and (where the binary is there) a misao daemon of its own.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { Harness } from '../fixtures/harness';
import { MisaoDaemon } from '../fixtures/misaoDaemon';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

/** The terminal sockets of a page: what is open now, the most there was at once, and the size each last sent. */
function watchSockets(page: Page) {
  const sockets = { open: new Set<object>(), most: 0, cols: new Map<object, number>(), liveCols: () => [...sockets.open].map((ws) => sockets.cols.get(ws)) };
  page.on('websocket', (ws) => {
    if (!/[?&]windowId=/.test(ws.url())) return;
    sockets.open.add(ws);
    sockets.most = Math.max(sockets.most, sockets.open.size);
    ws.on('close', () => sockets.open.delete(ws));
    ws.on('framesent', ({ payload }) => {
      if (typeof payload === 'string' && payload.startsWith('{"type":"resize"')) sockets.cols.set(ws, (JSON.parse(payload) as { cols: number }).cols);
    });
  });
  /** A document that is left takes its sockets with it, and Playwright does not say so for each. */
  const leave = () => sockets.open.clear();
  return Object.assign(sockets, { leave });
}

async function newScreen(page: Page, harness: Harness) {
  await page.addInitScript(([token]) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', 'next');
  }, [harness.uiToken]);
}

async function project(harness: Harness) {
  // A folder name with spaces and symbols.
  const dir = path.join(harness.rootDir, "作業 it's (1) & $x;");
  fs.mkdirSync(dir, { recursive: true });
  const projectId = await harness.createProject('terminal');
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });
  const { id } = await harness.api<{ id: number }>('/threads', { method: 'POST', body: JSON.stringify({ title: '端末', projectId }) });
  return { dir, projectId, threadId: id };
}

const xterm = (page: Page) => page.locator('.xterm').filter({ visible: true });
const plus = (page: Page) => page.getByRole('button', { name: 'タブを追加' }).filter({ visible: true });

/** `stty size` typed into the terminal on screen: the columns the program in it has. */
async function ttyCols(page: Page, file: string): Promise<number> {
  fs.rmSync(file, { force: true });
  await xterm(page).click();
  await page.keyboard.type(`stty size > ${file}`);
  await page.keyboard.press('Enter');
  await expect.poll(() => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '')).toMatch(/^\d+ \d+$/);
  return Number(fs.readFileSync(file, 'utf8').trim().split(' ')[1]);
}

/** The program's columns are those last sent by the one socket that is open (a redraw may be on its way). */
async function expectSameCols(page: Page, sockets: ReturnType<typeof watchSockets>, file: string) {
  await expect.poll(async () => {
    const [sent] = sockets.liveCols();
    return sockets.open.size === 1 && (await ttyCols(page, file)) === sent;
  }, { timeout: 30_000 }).toBe(true);
}

async function scenario(browser: Browser, harness: Harness, shot: string) {
  const { dir, threadId } = await project(harness);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ja-JP', serviceWorkers: 'block' });
  const page = await context.newPage();
  const sockets = watchSockets(page);
  await newScreen(page, harness);
  await page.goto(`${harness.baseUrl}/?thread=${threadId}`);

  // Made from "+": the place is the thread's, and the keyboard goes to the new terminal.
  await plus(page).click();
  await page.getByRole('menuitem', { name: 'ターミナル' }).click();
  const dialog = page.getByRole('dialog', { name: /ターミナル/ });
  await dialog.getByRole('button', { name: '作成して追加' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(xterm(page)).toHaveCount(1);
  await expect.poll(() => sockets.open.size).toBe(1);
  // The folder is moved to by a line typed into the shell, after the window was made.
  const cwd = path.join(harness.rootDir, 'cwd.txt');
  await expect.poll(async () => {
    await xterm(page).click();
    await page.keyboard.type(`pwd > ${cwd}`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    return fs.existsSync(cwd) ? fs.readFileSync(cwd, 'utf8').trim() : '';
  }).toBe(fs.realpathSync(dir));

  // Hidden behind the conversations: nothing connected. Back: one, and it is drawn again.
  await page.getByRole('tablist', { name: '開いているタブ' }).getByRole('tab', { name: 'チャット' }).click();
  await expect.poll(() => sockets.open.size).toBe(0);
  await page.getByRole('tablist', { name: '開いているタブ' }).last().getByRole('tab').last().click();
  await expect.poll(() => sockets.open.size).toBe(1);

  // The same window in a second place: a tab of the screen beside the thread.
  const windowId = await page.evaluate((key) => (JSON.parse(localStorage.getItem(key)!) as { tabs: { kind: string; data: { windowId: number } }[] })
    .tabs.find((tab) => tab.kind === 'terminal')!.data.windowId, `azito.frame.next.thread.${threadId}`);
  sockets.leave();
  await page.goto(`${harness.baseUrl}/?server=local&windowId=${windowId}`);
  await expect(xterm(page)).toHaveCount(1);
  await expect.poll(() => sockets.open.size).toBe(1);
  await page.getByRole('button', { name: '右に分ける' }).first().click();
  await expect(page.getByText('別の場所で表示しています').filter({ visible: true })).toHaveCount(1);
  await expect(xterm(page)).toHaveCount(1);
  await expect.poll(() => sockets.open.size).toBe(1);
  const out = path.join(harness.rootDir, 'size.txt');
  await expectSameCols(page, sockets, out);
  // It is the registered window here too: it can be moved to a chat, and made again when it is gone.
  await expect(page.getByRole('tablist', { name: '表示モード' }).filter({ visible: true })).toHaveCount(1);
  await expect(page.getByText('未登録')).toHaveCount(0);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${shot}-two.png`) });

  await page.getByRole('button', { name: 'ここに表示' }).filter({ visible: true }).click();
  await expect(page.getByText('別の場所で表示しています').filter({ visible: true })).toHaveCount(1);
  await expect.poll(() => sockets.open.size).toBe(1);
  await expectSameCols(page, sockets, out);

  // The border between the panes is moved: the terminal follows.
  const before = sockets.liveCols()[0]!;
  const border = page.getByRole('separator', { name: '区画の境目' }).first();
  await border.focus();
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 12 && sockets.liveCols()[0] === before; i += 1) await page.keyboard.press('ArrowLeft');
  await expect.poll(() => sockets.liveCols()[0]).not.toBe(before);
  await expectSameCols(page, sockets, out);
  expect(sockets.most).toBe(1);

  // The other frame and back: the connection goes with the screen.
  await page.getByRole('button', { name: 'いまの画面に戻す' }).click();
  await expect.poll(() => sockets.open.size).toBeLessThanOrEqual(1);
  sockets.leave();
  await page.goto(`${harness.baseUrl}/`);
  await expect(xterm(page)).toHaveCount(1);
  await expect.poll(() => sockets.open.size).toBe(1);
  await expectSameCols(page, sockets, out);
  await context.close();

  // A phone: opened by a finger, and nothing sticks out sideways.
  const phone = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, locale: 'ja-JP', serviceWorkers: 'block' });
  const small = await phone.newPage();
  const phoneSockets = watchSockets(small);
  await newScreen(small, harness);
  await small.goto(`${harness.baseUrl}/?server=local&windowId=${windowId}`);
  await expect(xterm(small)).toHaveCount(1);
  await expect.poll(() => phoneSockets.open.size).toBe(1);
  for (const width of [390, 320]) {
    await small.setViewportSize({ width, height: 700 });
    expect(await small.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  if (process.env.SHOTS_DIR) await small.screenshot({ path: path.join(process.env.SHOTS_DIR, `${shot}-phone.png`) });
  await phone.close();
}

const env = { SHELL: '/bin/sh', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };

test('tmux: one connection at the size of the place that shows the terminal', async ({ browser }) => {
  test.setTimeout(150_000);
  const harness = await Harness.start({ ownHome: true, env });
  try {
    await scenario(browser, harness, 'tmux');
  } finally {
    await harness.stop();
  }
});

test('misao: one connection at the size of the place that shows the terminal', async ({ browser }) => {
  test.setTimeout(150_000);
  test.skip(MisaoDaemon.cliPath() === null, 'no misao binary (MISAO_CLI)');
  const daemon = await MisaoDaemon.start();
  try {
    const harness = await Harness.start({ misaoSocket: daemon.socketPath, ownHome: true, env });
    try {
      await harness.api('/servers/local', { method: 'PUT', body: JSON.stringify({ defaultMux: 'misao' }) });
      await scenario(browser, harness, 'misao');
    } finally {
      await harness.stop();
    }
  } finally {
    await daemon.stop();
  }
});
