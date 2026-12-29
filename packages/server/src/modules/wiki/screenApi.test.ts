// What the wiki screen needs of the API.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, createPage, OPERATOR, proposal, type WikiFixture } from './testing/wikiFixture';

let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => { fx.dispose(); });

const PROJECT = { type: 'project' as const, projectId: 1 };
const read = () => fx.wiki.queries.readPage(OPERATOR, PROJECT, 'p');

describe('a person\'s own edit', () => {
  it('is never applied by itself, so that it is not marked as an unseen update', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    const made = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'b\n', autoApply: false }));
    expect(made).toMatchObject({ autoApplied: false, manualReasons: ['manual_requested'] });
  });
});

describe('history', () => {
  it('names the page, also after the page is gone', async () => {
    const made = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', title: 'Ports', kind: 'fact', source: 's', body: 'a\n' }));
    const { operationId } = await fx.wiki.changes.apply(OPERATOR, made.proposalId, { revision: 1 }, null);
    await fx.wiki.pages.revert(OPERATOR, operationId);
    expect((await fx.wiki.queries.history(OPERATOR, {})).map((h) => h.title)).toEqual(['Ports', 'Ports']);
  });
});

describe('a proposal that can no longer be applied', () => {
  it('is dismissed without stopping automatic updates of the page', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    const lost = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'x\n', autoApply: false }));
    const won = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'y\n', autoApply: false }));
    await fx.wiki.changes.apply(OPERATOR, won.proposalId, { revision: 1 }, null);
    expect((await fx.wiki.queries.getProposal(OPERATOR, lost.proposalId)).status).toBe('stale');
    await fx.wiki.changes.reject(OPERATOR, lost.proposalId, null, null);
    expect((await fx.wiki.queries.getProposal(OPERATOR, lost.proposalId)).status).toBe('rejected');
    expect((await read()).autoApplyBlocked).toBe(false);
  });
});

describe('what taking one change back would do', () => {
  it('lists the lines that leave and the lines that come back, and whether it can be done', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'keep\nold\n' });
    const first = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'keep\nnew\n' }));
    const preview = await fx.wiki.queries.revertPreview(OPERATOR, first.operationId!);
    expect(preview.revertible).toBe(true);
    expect(preview.diff.filter((l) => l.type !== 'same').map((l) => [l.type, l.text])).toEqual([['remove', 'new'], ['add', 'old']]);

    await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: (await read()).version, body: 'keep\nnew\nlater\n' }));
    expect((await fx.wiki.queries.revertPreview(OPERATOR, first.operationId!)).revertible).toBe(false);
  });

  it('is a person\'s to ask', async () => {
    await expect(fx.wiki.queries.revertPreview({ role: 'session', projectId: 1, sessionId: 1, isCurrent: () => true }, 1)).rejects.toMatchObject({ status: 403 });
  });
});
