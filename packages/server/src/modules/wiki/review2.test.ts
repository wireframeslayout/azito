// The second review of #788.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixture, createPage, OPERATOR, proposal, runGitSpec, type WikiFixture } from './testing/wikiFixture';
import type { ProposalInput, WikiScope } from './wikiTypes';

const PROJECT: WikiScope = { type: 'project', projectId: 1 };
let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => fx.dispose());

const git = (...args: string[]): string => execFileSync('git', ['-C', fx.root, ...args], { encoding: 'utf-8' });
const read = () => fx.wiki.queries.readPage(OPERATOR, PROJECT, 'p');

async function propose(body: string, extra: Partial<ProposalInput> = {}) {
  const { version } = await read();
  return fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body, ...extra }));
}

describe('a person\'s apply next to an update nobody saw', () => {
  async function setUp() {
    await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    await propose('a\nbad\n');
    return (await propose('b\nbad\n', { conflict: 'unknown' })).proposalId;
  }

  it('shows the unseen range in the difference and asks for it to be confirmed', async () => {
    const id = await setUp();
    const view = await fx.wiki.queries.getProposal(OPERATOR, id);
    expect(view.requiresUnseenConfirmation).toBe(true);
    expect(view.diff.filter((l) => l.type === 'add').map((l) => l.text)).toEqual(expect.arrayContaining(['b', 'bad']));
    expect(view.unseenChanges.filter((l) => l.type === 'add').map((l) => l.text)).toEqual(['bad']);
    await expect(fx.wiki.changes.apply(OPERATOR, id, { revision: 1 }, null)).rejects.toMatchObject({ code: 'unseen_updates_not_confirmed' });
    expect((await read()).body).toBe('a\nbad\n');

    await fx.wiki.changes.apply(OPERATOR, id, { revision: 1, confirmUnseen: true }, null);
    expect(await read()).toMatchObject({ body: 'b\nbad\n', unreviewedAutoUpdate: false, unreviewedChanges: [] });
  });

  it('leaves what was seen alone until then: going back removes the unseen line', async () => {
    await setUp();
    await fx.wiki.pages.revertToSeen(OPERATOR, PROJECT, 'p', { version: (await read()).version });
    expect((await read()).body).toBe('a\n');
  });

  it('moves what was seen only by the person\'s own change when the two are apart', async () => {
    const lines = Array.from({ length: 8 }, (_, i) => `l${i}`).join('\n');
    await createPage(fx.wiki, { pageId: 'p', body: `${lines}\n` });
    await propose(`${lines}\nbad\n`);
    const id = (await propose(`${lines.replace('l1', 'mine')}\nbad\n`, { conflict: 'unknown' })).proposalId;
    expect(await fx.wiki.queries.getProposal(OPERATOR, id)).toMatchObject({ requiresUnseenConfirmation: false, unseenChanges: [] });
    await fx.wiki.changes.apply(OPERATOR, id, { revision: 1 }, null);
    expect((await read()).unreviewedAutoUpdate).toBe(true);
    await fx.wiki.pages.revertToSeen(OPERATOR, PROJECT, 'p', { version: (await read()).version });
    expect((await read()).body).toContain('mine');
    expect((await read()).body).not.toContain('bad');
  });
});

describe.skipIf(process.platform === 'win32')('files the wiki writes for itself', () => {
  it.each(['.git/info/exclude', '.git/info/attributes', '.git/config', '.lock.db', '.git/HEAD', '.git/logs/HEAD'])(
    'does not follow a link at %s out of the wiki', async (managed) => {
      await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
      const outside = join(fx.dir, 'outside');
      writeFileSync(outside, 'keep me\n');
      mkdirSync(join(fx.root, managed, '..'), { recursive: true });
      rmSync(join(fx.root, managed), { force: true });
      symlinkSync(outside, join(fx.root, managed));
      const restarted = fx.open();
      expect(await restarted.init()).toMatchObject({ available: false });
      await expect(restarted.changes.propose(OPERATOR, proposal({ title: 't', kind: 'fact', source: 's', body: 'x\n' }))).rejects.toMatchObject({ status: 501 });
      expect(readFileSync(outside, 'utf-8')).toBe('keep me\n');
    });
});

describe('success and failure are judged the same way everywhere', () => {
  it('a recovery whose commit went in is done, not failed', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', kind: 'rule', body: 'old\n' });
    const made = await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'new\n' }));
    const script = join(__dirname, 'testing', 'crashChild.ts');
    spawnSync(process.execPath, ['--import', 'tsx', script, fx.dir, 'before-commit', 'apply', String(made.proposalId)], { cwd: join(__dirname, '..', '..', '..') });

    const restarted = fx.open({
      run: async (spec) => {
        const result = await runGitSpec(spec);
        if (spec.args.includes('update-ref')) throw new Error('lost the answer');
        return result;
      },
    });
    expect(await restarted.init()).toEqual({ available: true });
    expect((await restarted.queries.readPage(OPERATOR, PROJECT, 'p')).body).toBe('new\n');
    expect((await restarted.queries.getProposal(OPERATOR, made.proposalId)).status).toBe('applied');
    expect(git('status', '--porcelain')).toBe('');
  }, 60_000);

  it('a change answered as failed never happens, even when the check of the commit failed too', async () => {
    const { version } = await createPage(fx.wiki, { pageId: 'p', body: 'a\n' });
    let broken = false;
    const wiki = fx.open({
      run: (spec) => (broken && (spec.args.includes('update-ref') || spec.args.includes('log')) ? Promise.reject(new Error('git is gone')) : runGitSpec(spec)),
    });
    await wiki.init();
    broken = true;
    await expect(wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body: 'b\n' }))).rejects.toThrow('git is gone');
    broken = false;
    await createPage(wiki, { pageId: 'other', title: 'o', body: 'o\n' });
    expect((await wiki.queries.readPage(OPERATOR, PROJECT, 'p')).body).toBe('a\n');
    expect((await wiki.queries.listProposals(OPERATOR, {})).find((p) => p.pageId === 'p' && !p.isNewPage)?.status).toBe('failed');
  });
});
