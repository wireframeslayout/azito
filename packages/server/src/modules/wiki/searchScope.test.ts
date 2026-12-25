// The last review of #788: what a sentence search finds depends only on what may be seen, and on the whole page.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, createPage, OPERATOR, type WikiFixture } from './testing/wikiFixture';
import type { WikiAccess, WikiScope } from './wikiTypes';

const SESSION: WikiAccess = { role: 'session', projectId: 1, sessionId: 1, isCurrent: () => true };
const OTHER: WikiScope = { type: 'project', projectId: 2 };
let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => fx.dispose());

const found = async (q: string) => (await fx.wiki.queries.search(SESSION, { q })).map((h) => h.pageId);

it('is not changed by what another project holds', async () => {
  await createPage(fx.wiki, { pageId: 'mine', title: '手順', body: '権限を確認する\n' });
  const q = '権限について教えてください';
  expect(await found(q)).toEqual(['mine']);
  for (const [i, tail] of ['a', 'b', 'c', 'd', 'e', 'f'].entries()) {
    await createPage(fx.wiki, { scope: OTHER, pageId: `other-${i}`, title: `資料 ${tail}`, body: `権限${tail}\n権限について教えてください\n` });
  }
  expect(await found(q)).toEqual(['mine']);
});

describe('a match far down a long page', () => {
  beforeEach(async () => {
    await createPage(fx.wiki, { pageId: 'long', title: '手順', body: `${'ほかの話題が続く。\n'.repeat(2500)}本番へのデプロイは担当者が実行する\n` });
  });

  it.each(['本番にデプロイするときは誰が実行すればよいですか', 'デプロイ'])('is found by %j and shown', async (q) => {
    const hits = await fx.wiki.queries.search(OPERATOR, { q });
    expect(hits.map((h) => h.pageId)).toEqual(['long']);
    expect(hits[0].snippet).toContain('デプロイ');
  });
});

it('does not change settings after closing', async () => {
  await fx.wiki.init();
  await fx.wiki.close();
  expect(() => fx.wiki.queries.updateSettings(OPERATOR, { autoApplyEnabled: false, autoApplyMaxLines: 1 })).toThrow(expect.objectContaining({ code: 'wiki_unavailable' }));
});
