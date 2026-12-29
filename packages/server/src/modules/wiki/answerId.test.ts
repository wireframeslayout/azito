// The same held answer, given again after the hub died at any point of giving it, changes a page once.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { createFixture, createPage, OPERATOR, proposal, type WikiFixture } from './testing/wikiFixture';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => fx.dispose());

async function waiting(): Promise<number> {
  const { version } = await createPage(fx.wiki, { pageId: 'p', kind: 'rule', body: 'old\n' });
  return (await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'new\n' }))).proposalId;
}

const reopen = (): SqliteDatabase => openDatabase(join(fx.dir, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });

/** The changes written down for a proposal, finished or not. */
function operationsOf(proposalId: number): number {
  const db = reopen();
  try {
    return db.prepare('SELECT COUNT(*) FROM wiki_operations WHERE proposal_id = ?').pluck().get(proposalId) as number;
  } finally {
    db.close();
  }
}

describe('a held answer to a proposal, given again', () => {
  it.each(['before-write', 'before-commit', 'after-commit'])('after a death %s applies it once', async (stage) => {
    const id = await waiting();
    const script = join(__dirname, 'testing', 'crashChild.ts');
    const child = spawnSync(process.execPath, ['--import', 'tsx', script, fx.dir, stage, 'apply', String(id), ID], {
      cwd: join(__dirname, '..', '..', '..'), encoding: 'utf-8',
    });
    expect([0, 3], child.stderr).not.toContain(child.status);
    const wiki = fx.open();
    await expect(wiki.changes.apply(OPERATOR, id, { revision: 1 }, ID)).resolves.toEqual({ operationId: expect.any(Number) });
    expect((await wiki.queries.readPage(OPERATOR, { type: 'project', projectId: 1 }, 'p')).body).toBe('new\n');
    expect(operationsOf(id)).toBe(1);
  }, 60_000);

  it('succeeds when the death came before anything but the ID was written', async () => {
    const id = await waiting();
    const db = reopen();
    db.prepare('UPDATE wiki_proposals SET answer_id = ? WHERE id = ?').run(ID, id);
    db.close();
    await fx.wiki.changes.apply(OPERATOR, id, { revision: 1 }, ID);
    expect(operationsOf(id)).toBe(1);
  }, 60_000);

  it('succeeds when the refusal is already written, and only for the same ID', async () => {
    const id = await waiting();
    await fx.wiki.changes.reject(OPERATOR, id, 1, ID);
    await expect(fx.wiki.changes.reject(OPERATOR, id, 1, ID)).resolves.toBeUndefined();
    await expect(fx.wiki.changes.reject(OPERATOR, id, 1, 'another')).rejects.toMatchObject({ code: 'not_pending' });
    await expect(fx.wiki.changes.apply(OPERATOR, id, { revision: 1 }, ID)).rejects.toMatchObject({ code: 'not_pending' });
  }, 60_000);

  it('does not refuse a proposal that was moved onto a newer page meanwhile', async () => {
    const id = await waiting();
    await expect(fx.wiki.changes.reject(OPERATOR, id, 2, ID)).rejects.toMatchObject({ code: 'proposal_changed' });
    expect(fx.wiki.queries.proposalById(id)).toMatchObject({ status: 'pending' });
  }, 60_000);

  it('tells that what waits may have changed', async () => {
    let told = 0;
    const wiki = fx.open({ changed: () => { told++; } });
    await wiki.init();
    const before = told;
    await wiki.changes.propose(OPERATOR, proposal({ pageId: 'q', title: 'Q', kind: 'rule', source: 'docs', body: 'x\n' }));
    await expect.poll(() => told).toBeGreaterThan(before);
  }, 60_000);
});
