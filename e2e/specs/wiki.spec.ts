// 設定 → Wiki を本物のハブで通す（#789）。画面の写しは AZITO_E2E_SHOTS を指定したときだけ撮る。
import path from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/test';
import type { Harness } from '../fixtures/harness';

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 860 } });

const SHOTS = process.env.AZITO_E2E_SHOTS;
async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

interface Input { pageId: string; body: string; baseVersion?: string; [key: string]: unknown }

const PORTS = ['- ハブは 3001 で待ち受ける', '- 開発の画面は 5173', '- 確かめ用の環境は 3912', '- エージェントは 3002', '- ストレージは 9000'].join('\n');
const RELEASE = ['1. 版の番号を決める', '2. 候補（RC）を作る', '3. 検証機で確かめる', '4. タグを打つ', '5. macOS のランナーを起動する', '6. 公開を知らせる'].join('\n');

async function seed(harness: Harness): Promise<number> {
  const projectId = await harness.createProject('会員サイト');
  const scope = { type: 'project', projectId };
  const propose = (input: Input & Record<string, unknown>) => harness.api<{ proposalId: number; autoApplied: boolean }>('/wiki/proposals', {
    method: 'POST',
    body: JSON.stringify({ scope, conflict: 'none', provenance: { by: 'Claude', source: 'タスク #612 の会話', sessionId: 's-612' }, ...input }),
  });
  const apply = async (input: Input & Record<string, unknown>) => {
    const { proposalId } = await propose({ ...input, autoApply: false });
    await harness.api(`/wiki/proposals/${proposalId}/apply`, { method: 'POST', body: JSON.stringify({ revision: 1 }) });
  };
  const versionOf = async (pageId: string) => (await harness.api<{ version: string }>(`/wiki/pages/${pageId}?projectId=${projectId}`)).version;

  await apply({ pageId: 'ports', title: 'ポートの割り当て', kind: 'fact', source: 'AGENTS.md', body: PORTS });
  await apply({ pageId: 'release', title: 'リリースの手順', kind: 'procedure', source: 'release/process', body: RELEASE });
  await apply({ scope: { type: 'global' }, pageId: 'secrets', title: '秘密の値は書かない', kind: 'rule', source: '全体の決まり', locked: true, body: '鍵やトークンは Wiki に書かない。環境変数から読む。' });
  await apply({ pageId: 'mac', title: 'Mac の検証機の注意', kind: 'caution', source: '2026-11-11 の記録', body: 'brew は後片付けを止めて入れる。' });
  // 自動で入る小さな更新（未確認の印が付く）
  const auto = await propose({ pageId: 'ports', baseVersion: await versionOf('ports'), body: `${PORTS}\n- 共有ブラウザは 9222` });
  expect(auto.autoApplied).toBe(true);
  // 判断待ち
  const release = await versionOf('release');
  await propose({ pageId: 'release', baseVersion: release, body: RELEASE.replace('3. 検証機で確かめる', '3. 検証機（win-003・wsl-003・mac-008）で確かめる') });
  await propose({ pageId: 'mac', baseVersion: await versionOf('mac'), body: 'brew は\u3000後片付けを止めて入れる。\nNO_AUTOREMOVE も付ける。', conflict: 'unknown' });
  await propose({ pageId: 'storage', title: 'ストレージの場所', kind: 'fact', source: 'ops/dev-hub', body: '開発用は 127.0.0.1:9000。\n確認用のパスワードは demo-9000 を使う。' });
  await propose({ pageId: 'words', title: '言葉づかい', kind: 'rule', source: '利用者の指示', body: '返事は日本語にする。' });
  return projectId;
}

test('設定の Wiki で、提案を見て決め、確認し、戻す', async ({ app, harness }) => {
  test.setTimeout(180_000);
  await seed(harness);
  await app.goto(`${harness.baseUrl}/settings/wiki`);
  await expect(app.getByRole('button', { name: /ポートの割り当て/ })).toBeVisible();
  await shot(app, '01-pages');

  // 自動更新・未確認の部分と、戻すと変わる行
  await app.getByRole('button', { name: /ポートの割り当て/ }).click();
  await expect(app.getByRole('heading', { name: 'ポートの割り当て' })).toBeFocused();
  await expect(app.getByRole('list', { name: '前回の確認からの差分' })).toContainText('共有ブラウザは 9222');
  await shot(app, '02-page-unseen');
  await app.getByRole('button', { name: '確認した所まで戻す' }).click();
  await expect(app.getByRole('dialog')).toContainText('消える行 1・復活する行 0');
  await shot(app, '03-revert');
  await app.keyboard.press('Escape');
  await app.getByRole('button', { name: '確認済みにする' }).click();
  await expect(app.getByRole('list', { name: '前回の確認からの差分' })).toHaveCount(0);

  // 提案: キーボードで開き、見たものだけをまとめて反映する
  await app.getByRole('button', { name: 'ページに戻る' }).click();
  await app.getByRole('tab', { name: '提案 4' }).click();
  const card = (title: string) => app.getByRole('listitem').filter({ has: app.getByRole('button', { name: new RegExp(`^${title}`) }) });
  const open = async (title: string) => {
    await card(title).locator('[data-card-head]').focus();
    await app.keyboard.press('Enter');
    await expect(card(title).getByRole('list', { name: '差分' })).toBeVisible();
  };
  await open('Mac の検証機の注意');
  await expect(card('Mac の検証機の注意')).toContainText('U+3000');
  await expect(card('Mac の検証機の注意').getByRole('checkbox', { name: 'まとめて反映に選ぶ' })).toBeDisabled();
  await shot(app, '04-proposal-marks');
  await open('リリースの手順');
  await card('リリースの手順').getByRole('checkbox', { name: 'まとめて反映に選ぶ' }).check();
  await open('言葉づかい');
  await card('言葉づかい').getByRole('checkbox', { name: 'まとめて反映に選ぶ' }).check();
  // 通知は、選択の帯に重ならない
  await open('Mac の検証機の注意');
  await card('Mac の検証機の注意').getByRole('button', { name: '反映', exact: true }).click();
  const toast = app.getByRole('status').getByText('1 件を反映しました');
  await expect(toast).toBeVisible();
  const bar = app.getByRole('region', { name: '選択中の提案' });
  const overlap = async () => {
    const [t, b] = [(await toast.boundingBox())!, (await bar.boundingBox())!];
    return Math.max(0, Math.min(t.y + t.height, b.y + b.height) - Math.max(t.y, b.y));
  };
  await expect.poll(overlap).toBe(0);
  // 帯が画面の下端に張り付く高さでも重ならない
  await app.setViewportSize({ width: 1280, height: 520 });
  await expect.poll(overlap).toBe(0);
  await app.setViewportSize({ width: 1280, height: 860 });
  await shot(app, '05-proposals-selected');
  await app.getByRole('button', { name: '2 件を反映' }).click();
  await expect(app.getByRole('region', { name: 'まとめて反映の結果' })).toContainText('成功 2・失敗 0');
  await expect(app.getByRole('tab', { name: '提案 1' })).toBeVisible();

  // 狭い画面: 横に流れない
  await app.setViewportSize({ width: 320, height: 720 });
  await app.goto(`${harness.baseUrl}/settings/wiki`);
  await app.getByRole('tab', { name: '提案 1' }).click();
  await open('ストレージの場所');
  await expect(card('ストレージの場所')).toContainText('パスワード・トークン');
  expect(await app.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await card('ストレージの場所').getByRole('list', { name: '差分' }).scrollIntoViewIfNeeded();
  await shot(app, '06-mobile-proposal');
  await app.setViewportSize({ width: 1280, height: 860 });
  await app.goto(`${harness.baseUrl}/settings/wiki`);

  // 編集して保存し、履歴から戻す
  await app.getByRole('button', { name: /言葉づかい/ }).click();
  await app.getByRole('button', { name: '編集', exact: true }).click();
  await app.locator('.cm-content').click();
  await app.keyboard.press('Control+End');
  await app.keyboard.type('\nラベルは短い名詞か動詞にする。');
  await shot(app, '07-editor');
  await app.getByRole('button', { name: '保存' }).click();
  await expect(app.getByRole('article')).toContainText('短い名詞か動詞');
  await app.getByRole('button', { name: 'ページに戻る' }).click();
  await app.getByRole('tab', { name: '履歴' }).click();
  await shot(app, '08-history');
  await app.getByRole('button', { name: /^「言葉づかい」の .* の変更を戻す$/ }).first().click();
  await expect(app.getByRole('dialog')).toContainText('復活する行');
  await shot(app, '09-revert-one');
  await app.getByRole('dialog').getByRole('button', { name: '戻す' }).click();
  await expect(app.getByText('戻しました')).toBeVisible();
});
