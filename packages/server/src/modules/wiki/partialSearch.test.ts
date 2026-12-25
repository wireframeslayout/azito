import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isSentence, piecesOf } from './partialSearch';
import { createFixture, createPage, OPERATOR, type WikiFixture } from './testing/wikiFixture';

describe('pieces of a sentence', () => {
  it('takes words and runs of characters, without the particles', () => {
    const pieces = piecesOf('approve-execution のあとに何を呼べばよいですか。');
    expect(pieces).toContain('approve-execution');
    expect(pieces).not.toContain('ですか');
    expect(piecesOf('本番環境')).toEqual(['本番', '本番環', '番環', '番環境', '環境']);
  });

  it('tells a sentence from keywords', () => {
    expect(isSentence('デプロイの方法を教えてください')).toBe(true);
    expect(isSentence('hub 削除')).toBe(false);
  });
});

describe('search with a sentence', () => {
  let fx: WikiFixture;
  beforeEach(async () => {
    fx = createFixture();
    await createPage(fx.wiki, { pageId: 'deploy', title: 'デプロイ', body: '本番へのデプロイは deploy.sh を実行する\n' });
    await createPage(fx.wiki, { pageId: 'words', title: '言葉づかい', body: '返答は日本語にする\n' });
    await createPage(fx.wiki, { scope: { type: 'global' }, pageId: 'locked', title: '決まり', kind: 'rule', locked: true, body: '秘密は書かない\n' });
  });
  afterEach(() => { fx.dispose(); });

  it.each(['デプロイの方法', '本番にデプロイするときは何を実行すればよいですか。'])('finds the page for %j and says the match is partial', async (q) => {
    const hits = await fx.wiki.queries.search(OPERATOR, { q });
    expect(hits[0]).toMatchObject({ pageId: 'deploy', match: 'partial' });
    expect(hits.map((h) => h.pageId)).not.toContain('locked');
    expect(hits[0].snippet).toContain('デプロイ');
  });

  it('keeps an exact match exact', async () => {
    expect(await fx.wiki.queries.search(OPERATOR, { q: 'デプロイ' })).toMatchObject([{ pageId: 'deploy', match: 'all' }]);
  });

  it('says nothing for a sentence about something else', async () => {
    expect(await fx.wiki.queries.search(OPERATOR, { q: '自動車保険の更新手続きを知りたいです。' })).toEqual([]);
  });
});
