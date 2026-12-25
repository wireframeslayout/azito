// The wiki inside the hub's life: closing it, and the database checks of the generations (#770) over its tables.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../shared/db/Database';
import { takeBaseline } from '../../shared/db/generation/checks';
import { hashContent } from '../../shared/db/generation/contentHash';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { join } from 'node:path';
import { createFixture, createPage, OPERATOR, proposal, runGitSpec, type WikiFixture } from './testing/wikiFixture';

let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => fx.dispose());

describe('closing', () => {
  it('waits for the change being written, then refuses new ones', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    let release = (): void => undefined;
    let held = false;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const wiki = fx.open({
      run: async (spec) => {
        if (held && spec.args.includes('update-ref')) await gate;
        return runGitSpec(spec);
      },
    });
    await wiki.init();
    held = true;
    const writing = wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'b\n' }));
    let closed = false;
    const closing = wiki.close().then(() => { closed = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(closed).toBe(false);
    release();
    await Promise.all([writing, closing]);
    expect((await writing).autoApplied).toBe(true);
    await expect(wiki.queries.listPages(OPERATOR)).rejects.toMatchObject({ code: 'wiki_unavailable' });
  });

  it('waits for an opening that is still running', async () => {
    const wiki = fx.open();
    void wiki.init();
    await wiki.close();
    expect(await wiki.init()).toMatchObject({ available: false });
  });
});

it('leaves a database the generation checks can read', async () => {
  await createPage(fx.wiki, { pageId: 'p', title: '復帰', body: '権限を確かめる\n' });
  const db = openDatabase(join(fx.dir, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  try {
    expect(hashContent(db)).toMatch(/^[0-9a-f]{64}$/);
    expect(takeBaseline(db).tables.has('wiki_pairs')).toBe(true);
  } finally {
    db.close();
  }
});
