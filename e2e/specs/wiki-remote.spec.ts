// Wiki の本文は、エージェントが書く。表示しただけで、外へは何も取りに行かない（#789）。
import { test, expect } from '../fixtures/test';

test.use({ serviceWorkers: 'block' });

const HOST = 'https://tracker.example';
const BODY = [
  `![md](${HOST}/md.png)`,
  `<img src="${HOST}/img.png" srcset="${HOST}/srcset.png 2x">`,
  `<picture><source srcset="${HOST}/source.png"><img src="${HOST}/picture.png"></picture>`,
  `<iframe src="${HOST}/frame.html"></iframe>`,
  `<video src="${HOST}/video.mp4" poster="${HOST}/poster.png" autoplay></video>`,
  `<audio src="${HOST}/audio.mp3" autoplay></audio>`,
  `<object data="${HOST}/object.bin"></object>`,
  `<embed src="${HOST}/embed.bin">`,
  `<div style="background:url(${HOST}/css.png)">css</div>`,
  `<style>body { background-image: url(${HOST}/style.png) }</style>`,
  `<link rel="stylesheet" href="${HOST}/link.css"><link rel="preload" as="image" href="${HOST}/preload.png">`,
  `<svg><image href="${HOST}/svg.png"/></svg>`,
  `<input type="image" src="${HOST}/input.png">`,
  `<table background="${HOST}/table.png"><tr><td>t</td></tr></table>`,
  `<meta http-equiv="refresh" content="0;url=${HOST}/refresh">`,
  '```mermaid\ngraph TD; A["<img src=\'' + HOST + '/mermaid.png\'>"]\n```',
].join('\n\n');

test('Wiki の本文とプレビューは、押すまで外へ取りに行かない', async ({ app, harness }) => {
  test.setTimeout(120_000);
  const requests: string[] = [];
  await app.context().route(`${HOST}/**`, async (route) => {
    requests.push(route.request().url());
    await route.fulfill({ status: 200, contentType: 'image/png', body: '' });
  });
  const made = await harness.api<{ proposalId: number }>('/wiki/proposals', {
    method: 'POST',
    body: JSON.stringify({ scope: { type: 'global' }, pageId: 'remote', title: '外部の読み込み', kind: 'fact', source: 'e2e', body: BODY, conflict: 'none', autoApply: false, provenance: { by: 'e2e', source: 'e2e' } }),
  });
  await harness.api(`/wiki/proposals/${made.proposalId}/apply`, { method: 'POST', body: JSON.stringify({ revision: 1 }) });

  await app.goto(`${harness.baseUrl}/settings/wiki`);
  await app.getByRole('button', { name: /外部の読み込み/ }).click();
  const article = app.getByRole('article');
  await expect(article.getByRole('button', { name: new RegExp('md\\.png') })).toBeVisible();
  await app.getByRole('button', { name: '編集', exact: true }).click();
  await app.getByRole('tab', { name: 'プレビュー' }).click();
  await expect(app.getByRole('button', { name: new RegExp('md\\.png') })).toBeVisible();
  // 遅れて始まる読み込みも数える
  await app.waitForTimeout(1500);
  expect(requests).toEqual([]);

  await app.getByRole('button', { name: new RegExp('md\\.png') }).click();
  await expect.poll(() => requests).toEqual([`${HOST}/md.png`]);
});
