// 「DevTools」で開いた画面が、署名付きの経路（`/devtools-fe/~<署名>/...`）で実際に動くことを確かめる。
//
// 前提（欠けていれば理由を出して飛ばす）:
//  - 9222 番が空いていること。ハブの共有ブラウザのデバッグ用ポートは固定なので、ほかのハブのブラウザが
//    動いている機械では、そのブラウザを覗いてしまう。
//  - DevTools の画面の配布元（chrome-devtools-frontend.appspot.com）に届くこと。
import crypto from 'node:crypto';
import net from 'node:net';
import { test, expect } from '../fixtures/test';

const DEBUG_PORT = 9222;
const CDN = 'https://chrome-devtools-frontend.appspot.com/';
const MARKER = 'azito-devtools-e2e';

const portIsFree = (port: number): Promise<boolean> => new Promise((resolve) => {
  const server = net.createServer();
  server.once('error', () => resolve(false));
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
});

/** `signUrlToken(key, 'devtools', 'devtools', exp)` of the hub, whose key comes from its UI token. */
function devtoolsSegment(uiToken: string, expiresAt: number): string {
  const key = Buffer.from(crypto.hkdfSync('sha256', uiToken, 'azito', 'media-url', 32));
  const payload = Buffer.from(JSON.stringify({ scope: 'devtools', sub: 'devtools', exp: expiresAt })).toString('base64url');
  return `~${payload}.${crypto.createHmac('sha256', key).update(payload).digest('base64url')}`;
}

test.beforeAll(async () => {
  test.skip(!(await portIsFree(DEBUG_PORT)), `port ${DEBUG_PORT} is in use (another hub's browser)`);
  const reachable = await fetch(CDN, { signal: AbortSignal.timeout(10_000) }).then(() => true, () => false);
  test.skip(!reachable, `the DevTools frontend CDN is unreachable`);
});

test.afterAll(async ({ harness }) => {
  await harness.api('/browser/stop', { method: 'POST', body: JSON.stringify({ server: 'local' }) }).catch(() => {});
});

test('画面の DevTools から要素とコンソールが使える', async ({ app, harness }) => {
  const projectId = await harness.createProject('e2e-devtools');
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: harness.rootDir }) });
  await harness.api('/browser/open', {
    method: 'POST',
    body: JSON.stringify({ server: 'local', url: `${harness.baseUrl}/api/health?${MARKER}` }),
  });

  const failed: string[] = [];
  app.context().on('response', (res) => {
    if (res.url().includes('/devtools-fe/') && res.status() >= 400) failed.push(`${res.status()} ${res.url().split('/@')[1]}`);
  });
  await app.goto(`${harness.baseUrl}/projects/${projectId}`);
  await app.getByRole('button').filter({ hasText: MARKER }).first().click();

  const popupPromise = app.waitForEvent('popup');
  await app.getByRole('button', { name: 'DevTools', exact: true }).click();
  const devtools = await popupPromise;
  await devtools.waitForURL(/\/devtools-fe\/~[^/]+\/@[0-9a-f]+\/devtools_app\.html\?ws=/);

  await expect(devtools.getByRole('tab', { name: 'Elements' })).toBeVisible({ timeout: 60_000 });
  await expect(devtools.locator('.elements-disclosure').getByText('body').first()).toBeVisible({ timeout: 30_000 });
  await devtools.getByRole('tab', { name: 'Console' }).click();
  await devtools.locator('.console-prompt-editor-container .cm-content').click();
  await devtools.keyboard.type('location.search + (40 + 2)');
  await devtools.keyboard.press('Enter');
  await expect(devtools.locator('.console-view').getByText(`?${MARKER}42`)).toBeVisible({ timeout: 30_000 });
  if (process.env.AZITO_E2E_SHOT) await devtools.screenshot({ path: process.env.AZITO_E2E_SHOT });
  expect(failed.filter((line) => line.startsWith('401'))).toEqual([]);
  console.log(`[devtools] requests answered with an error: ${JSON.stringify(failed)}`);
});

test('署名が無い・期限切れ・閲覧のみの端末は開けない', async ({ harness, request }) => {
  const path = (segment: string) => `${harness.baseUrl}/devtools-fe/${segment}@0000/devtools_app.html`;
  expect((await request.get(path(''))).status()).toBe(401);
  expect((await request.get(path(`${devtoolsSegment(harness.uiToken, Date.now() - 1000)}/`))).status()).toBe(401);
  // 同じ作り方の、期限内の署名は通る（配布元に無い版なので、配布元の答えが返る）。
  expect((await request.get(path(`${devtoolsSegment(harness.uiToken, Date.now() + 60_000)}/`))).status()).not.toBe(401);

  const { token } = await harness.api<{ token: string }>('/clients', {
    method: 'POST', body: JSON.stringify({ name: 'e2e-read', kind: 'browser', scope: 'read' }),
  });
  const headers = { Authorization: `Bearer ${token}` };
  expect((await request.get(`${harness.baseUrl}/api/browser/devtools?server=local`, { headers })).status()).toBe(403);
  const ticket = await request.post(`${harness.baseUrl}/api/ws-ticket`, { headers, data: { mode: 'devtools' } });
  expect(ticket.status()).toBe(403);
});
