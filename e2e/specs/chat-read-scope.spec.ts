// A browser whose key is changed to a read-only one holds nothing made from a conversation: a chat named by a mark, a draft,
// the input history and a finished row, then the change by a pairing code, and the way back to the UI token.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000, locale: 'ja-JP' });

let hub: ChatHub;
test.beforeAll(async () => { hub = await startChatHub(); });
test.afterAll(async () => { await hub.stop(); });

const MARK = 'MARK652';

/** Everything the browser holds or shows: both storages, IndexedDB, the page with its attributes and the inputs. */
const held = (page: Page): Promise<string> => page.evaluate(async () => {
  const stored = [localStorage, sessionStorage].flatMap((storage) => Object.keys(storage).map((key) => `${key}=${storage.getItem(key)}`));
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name!);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    for (const store of Array.from(db.objectStoreNames)) {
      const values = await new Promise<unknown[]>((resolve) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result);
      });
      stored.push(`${name}/${store}=${JSON.stringify(values)}`);
    }
    db.close();
  }
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'), (input) => input.value);
  return [...stored, ...inputs, document.title, document.documentElement.outerHTML].join('\n');
});

test('leaves no title and nothing said once the key is read-only, and names them again with the UI token', async ({ page }) => {
  test.setTimeout(90_000);
  const base = hub.harness.baseUrl;
  const workspace = `${base}/workspace/${hub.projectId}`;
  await page.addInitScript(() => { localStorage.setItem('azito-language', 'ja'); });
  await page.goto(workspace);
  await page.getByPlaceholder('AZITO_UI_TOKEN').fill(hub.harness.uiToken);
  await page.getByRole('button', { name: '接続' }).click();

  const gate = path.join(hub.harness.rootDir, 'gate');
  await page.getByRole('button', { name: 'チャット', exact: true }).click();
  await page.getByRole('button', { name: '新しいチャット' }).click();
  await page.getByRole('textbox', { name: '最初の発言' }).fill(`${MARK} hold:${gate}`);
  await page.getByRole('button', { name: '開始' }).click();
  await page.getByRole('alertdialog', { name: 'このフォルダーを信頼しますか' }).getByRole('button', { name: '信頼する' }).click();
  const box = page.getByRole('combobox', { name: 'プロンプトを入力…' });
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible();
  await box.fill(`${MARK} まだ送っていない`);
  // Looked away when it ends, so that a finished row is kept.
  await page.goto(`${base}/settings/devices`);
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('azito.transcript.draft.')))).toBe(true);
  fs.writeFileSync(gate, '');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('active-windows-finished') ?? '')).toContain(MARK);
  expect(await held(page)).toContain(MARK);

  const { code } = await hub.harness.api<{ code: string }>('/pairing-codes', { method: 'POST', body: JSON.stringify({ scope: 'read' }) });
  await page.goto(`${base}/settings/devices#pair=${code}`);
  const offer = page.getByRole('dialog');
  await expect(offer.getByText('未送信の書きかけ: 1 件')).toBeVisible();
  await offer.getByLabel('端末の名前').fill('閲覧だけ');
  // Right after the change the hub does not say what the new key may do: nothing kept is drawn until it does.
  let down = true;
  await page.route('**/api/auth/me', (route) => (down ? route.abort() : route.continue()));
  await offer.getByRole('button', { name: '登録', exact: true }).click();
  await expect(page.getByText('この端末でできることを確認できません。')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain(MARK);
  down = false;
  await page.waitForFunction(() => localStorage.getItem('azito.browserScope')?.includes('"read"'));
  await page.unroute('**/api/auth/me');

  for (const url of [workspace, `${base}/settings/devices`, workspace]) {
    await page.goto(url);
    await expect(page.getByText('閲覧のみ', { exact: false }).first()).toBeVisible();
    expect(await held(page)).not.toContain(MARK);
  }

  await page.goto(`${base}/settings/devices`);
  await page.getByRole('button', { name: '管理クライアントに変更' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('UI トークン').fill(hub.harness.uiToken);
  await dialog.getByRole('button', { name: '変更' }).click();
  await page.waitForFunction(() => localStorage.getItem('azito.browserScope')?.includes('"full"'));
  await page.goto(workspace);
  await expect(page.getByText(MARK, { exact: false }).first()).toBeVisible();
});
