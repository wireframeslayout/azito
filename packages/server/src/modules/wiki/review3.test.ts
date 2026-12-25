// The third review of #788.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, createPage, OPERATOR, proposal, runGitSpec, type WikiFixture } from './testing/wikiFixture';
import { proposalsQuerySchema } from './wikiSchemas';

let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => { fx.dispose(); });

const PROJECT = { type: 'project' as const, projectId: 1 };

it('answers success when the change is in, even if the shared index cannot be brought up to it', async () => {
  const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
  let broken = false;
  // `read-tree` without the temporary index is the sync of the shared one.
  const wiki = fx.open({
    run: (spec) => (broken && spec.args.includes('read-tree') && !spec.env?.GIT_INDEX_FILE.includes('azito-index-')
      ? Promise.reject(new Error('index is gone'))
      : runGitSpec(spec)),
  });
  await wiki.init();
  broken = true;
  const made = await wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'b\n' }));
  expect(made.autoApplied).toBe(true);
  expect((await wiki.queries.readPage(OPERATOR, PROJECT, 'p')).body).toBe('b\n');
  expect((await wiki.queries.getProposal(OPERATOR, made.proposalId)).status).toBe('applied');
});

it('accepts every proposal status the contract names', () => {
  for (const status of ['pending', 'applied', 'rejected', 'stale', 'failed']) {
    expect(proposalsQuerySchema.safeParse({ status }).success).toBe(true);
  }
});

describe('a sentence against a large wiki', () => {
  it('looks only at pages the index offers, and finds the one that holds the words', async () => {
    const filler = 'ほかの話題についての長い説明が続きます。'.repeat(3000);
    for (let i = 0; i < 40; i++) await createPage(fx.wiki, { pageId: `filler-${i}`, title: `資料 ${i}`, body: `${filler}${i}\n` });
    await createPage(fx.wiki, { pageId: 'deploy', title: '手順', body: '本番へのデプロイは担当者が実行する\n' });
    const hits = await fx.wiki.queries.search(OPERATOR, { q: '本番にデプロイするときは何を実行すればよいですか' });
    expect(hits[0]).toMatchObject({ pageId: 'deploy', match: 'partial' });
    expect(hits.length).toBeLessThanOrEqual(20);
  }, 120_000);
});
