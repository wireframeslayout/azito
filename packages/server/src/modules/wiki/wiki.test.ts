import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitNotFoundError } from '../../shared/exec/commandSpec';
import type { SqliteDatabase } from '../../shared/db/Database';
import { createFixture, createPage, openWiki, OPERATOR, proposal, PROJECTS, runGitSpec, type WikiFixture } from './testing/wikiFixture';
import type { WikiAccess, WikiScope } from './wikiTypes';

const PROJECT: WikiScope = { type: 'project', projectId: 1 };
const GLOBAL: WikiScope = { type: 'global' };
const SESSION: WikiAccess = { role: 'session', projectId: 1, sessionId: 1, isCurrent: () => true };

let fx: WikiFixture;
beforeEach(() => { fx = createFixture(); });
afterEach(() => fx.dispose());

const git = (...args: string[]): string => execFileSync('git', ['-C', fx.root, ...args], { encoding: 'utf-8' });

describe('placement', () => {
  it('keeps global and per-project folders in one git history, with the operation number at the end of the message', async () => {
    await createPage(fx.wiki, { pageId: 'ports', body: 'a\n' });
    await createPage(fx.wiki, { scope: GLOBAL, pageId: 'words', title: 'Words', body: 'b\n' });
    const folders = readdirSync(fx.root).filter((n) => !n.startsWith('.'));
    expect(folders.sort()).toEqual(['global', expect.stringMatching(/^project-1-[0-9a-f]{12}$/)]);
    expect(git('log', '-1', '--format=%B').trim().split('\n').at(-1)).toMatch(/^Azito-Op: op-\d+-[0-9a-f]+$/);
    expect(git('status', '--porcelain')).toBe('');
  });

  it('does not hand the pages of a project to another project that reuses its id', async () => {
    const { pageId } = await createPage(fx.wiki, { pageId: 'secret-of-first', body: 'a\n' });
    const reborn = fx.open({ projects: [{ id: 1, createdAt: '2027-01-01 00:00:00' }] });
    await reborn.init();
    expect(await reborn.queries.listPages(OPERATOR, 1)).toEqual([]);
    await expect(reborn.queries.readPage(OPERATOR, PROJECT, pageId)).rejects.toMatchObject({ code: 'page_not_found' });
  });

  it('closes the feature with the reason when git is missing', async () => {
    const wiki = fx.open({ run: () => Promise.reject(new GitNotFoundError('git is not installed')) });
    expect(await wiki.init()).toEqual({ available: false, reason: 'git is not installed' });
    await expect(wiki.queries.listPages(OPERATOR)).rejects.toMatchObject({ code: 'wiki_unavailable', status: 501 });
  });

  it('writes LF and ignores the git variables and configuration the hub was started with', async () => {
    const config = join(fx.dir, 'hostile.gitconfig');
    writeFileSync(config, '[core]\n\tautocrlf = true\n[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = no-such-program\n');
    vi.stubEnv('GIT_CONFIG_GLOBAL', config);
    vi.stubEnv('GIT_DIR', join(fx.dir, 'elsewhere'));
    vi.stubEnv('GIT_INDEX_FILE', join(fx.dir, 'elsewhere-index'));
    const { pageId } = await createPage(fx.wiki, { body: 'a\r\nb\r\n' });
    vi.unstubAllEnvs();
    const folder = readdirSync(fx.root).find((n) => n.startsWith('project-'))!;
    expect(readFileSync(join(fx.root, folder, `${pageId}.md`), 'utf-8')).not.toContain('\r');
  });
});

describe('search', () => {
  beforeEach(async () => {
    await createPage(fx.wiki, { pageId: 'recovery', title: '復帰の手順', body: '公開の前に権限を確かめる。ＡＺＩＴＯ Hub ﾊﾌﾞ\n' });
  });

  it.each(['復帰', '公開', '権限', '権', 'る', 'b ハ', '権限を確かめる', 'azito', 'AZITO', 'ａｚｉｔｏ', 'ハブ', 'hub 権限', 'azito　公開'])('finds %j', async (q) => {
    expect((await fx.wiki.queries.search(OPERATOR, { q })).map((h) => h.pageId)).toEqual(['recovery']);
  });

  it.each(['削除', '100%', '_', '"', 'hub 削除', 'AND OR ('])('does not match %j', async (q) => {
    expect(await fx.wiki.queries.search(OPERATOR, { q })).toEqual([]);
  });

  it('puts locked global rules first, then the project, then the global wiki, and says what each hit is', async () => {
    await createPage(fx.wiki, { scope: GLOBAL, pageId: 'g-fact', title: 'a', body: '権限\n' });
    await createPage(fx.wiki, { scope: GLOBAL, pageId: 'g-lock', title: 'z', kind: 'rule', locked: true, body: '権限\n' });
    await createPage(fx.wiki, { scope: { type: 'project', projectId: 2 }, pageId: 'other', body: '権限\n' });
    const hits = await fx.wiki.queries.search(SESSION, { q: '権限' });
    expect(hits.map((h) => h.pageId)).toEqual(['g-lock', 'recovery', 'g-fact']);
    expect(hits[0]).toMatchObject({ scope: GLOBAL, kind: 'rule', locked: true, unreviewedAutoUpdate: false, reviewedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
  });
});

describe('scope of a session', () => {
  it('reads its project and the global wiki, nothing else', async () => {
    const other = await createPage(fx.wiki, { scope: { type: 'project', projectId: 2 }, pageId: 'other', body: 'x\n' });
    await expect(fx.wiki.queries.readPage(SESSION, { type: 'project', projectId: 2 }, other.pageId)).rejects.toMatchObject({ status: 403 });
    await expect(fx.wiki.queries.search(SESSION, { q: 'x', projectId: 2 })).rejects.toMatchObject({ status: 403 });
    await expect(fx.wiki.queries.listPages(SESSION, 2)).rejects.toMatchObject({ status: 403 });
    await expect(fx.wiki.changes.propose(SESSION, proposal({ scope: { type: 'project', projectId: 2 }, title: 't', kind: 'fact', source: 's', body: 'y\n' }))).rejects.toMatchObject({ status: 403 });
    expect(await fx.wiki.queries.listPages(SESSION)).toEqual([]);
    await expect(fx.wiki.queries.listProposals(SESSION, {})).rejects.toMatchObject({ status: 403 });
    await expect(fx.wiki.queries.history(SESSION, {})).rejects.toMatchObject({ status: 403 });
    await expect(fx.wiki.queries.getProposal(SESSION, 1)).rejects.toMatchObject({ status: 403 });
  });

  it('cannot apply, reject, revert, review or change the settings', async () => {
    const made = await fx.wiki.changes.propose(SESSION, proposal({ title: 't', kind: 'rule', source: 's', body: 'y\n' }));
    for (const call of [
      () => fx.wiki.changes.apply(SESSION, made.proposalId, { revision: 1 }, null),
      () => fx.wiki.changes.reject(SESSION, made.proposalId, null, null),
      () => fx.wiki.pages.revert(SESSION, 1),
      () => fx.wiki.pages.revertToSeen(SESSION, PROJECT, made.pageId, { version: 'x' }),
      () => fx.wiki.pages.review(SESSION, PROJECT, made.pageId, { version: 'x' }),
      async () => fx.wiki.queries.updateSettings(SESSION, { autoApplyEnabled: false, autoApplyMaxLines: 1 }),
    ]) await expect(call()).rejects.toMatchObject({ status: 403 });
    expect((await fx.wiki.queries.getProposal(OPERATOR, made.proposalId)).external).toBe(true);
  });
});

describe('proposals', () => {
  it('excludes rejected conversation proposals', async () => {
    const made = await fx.wiki.changes.propose(SESSION, proposal({
      pageId: 'discarded', title: 'Discarded', kind: 'fact', source: 'test', body: 'draft\n', autoApply: false,
    }));
    expect(fx.wiki.queries.sessionProposals(OPERATOR, [1]).map(({ status }) => status)).toEqual(['pending']);
    await fx.wiki.changes.reject(OPERATOR, made.proposalId, null, null);
    expect(fx.wiki.queries.sessionProposals(OPERATOR, [1])).toEqual([]);
    expect(fx.wiki.queries.sessionProposals(OPERATOR, [1])).toEqual([]);
  });

  it('pages proposal activity by event kind, time and id without loading full proposal rows', async () => {
    const made = await fx.wiki.changes.propose(SESSION, proposal({ pageId: 'activity', title: 'Activity', kind: 'fact', source: 'test', body: 'draft\n', autoApply: false }));
    const first = fx.wiki.queries.sessionActivityProposals(OPERATOR, [1], null, 10);
    expect(first).toHaveLength(1);
    const [proposed] = first;
    if (!proposed || 'unreadable' in proposed) throw new Error('the proposal cannot be read');
    expect(proposed).toMatchObject({ id: made.proposalId, activityKind: 'wiki_proposed', pageId: 'activity' });
    await fx.wiki.changes.reject(OPERATOR, made.proposalId, null, null);
    expect(fx.wiki.queries.sessionActivityProposals(OPERATOR, [1], { at: proposed.activityAt, kind: 'wiki_proposed', sourceId: made.proposalId }, 10)).toEqual([]);
  });

  it('reads on past a proposal written at 24:00:00, and tells once of one that cannot be read', async () => {
    const warn = vi.fn();
    let db!: SqliteDatabase;
    const wiki = openWiki(fx.dir, { warn }, (opened) => { db = opened; });
    try {
      await wiki.init();
      const late = await wiki.changes.propose(SESSION, proposal({ pageId: 'late', title: 'T', kind: 'fact', source: 'test', body: 'draft\n', autoApply: false }));
      const broken = await wiki.changes.propose(SESSION, proposal({ pageId: 'broken', title: 'T', kind: 'fact', source: 'test', body: 'draft\n', autoApply: false }));
      const set = db.prepare('UPDATE wiki_proposals SET created_at = ?, content = COALESCE(?, content) WHERE id = ?');
      set.run('2026-01-02 24:00:00', null, late.proposalId);
      set.run('2026-01-01 00:00:00', 'SECRET not a page', broken.proposalId);
      const read = (before: Parameters<typeof wiki.queries.sessionActivityProposals>[2]) => wiki.queries.sessionActivityProposals(OPERATOR, [1], before, 1);
      const [first] = read(null);
      expect(first).toMatchObject({ id: late.proposalId, activityAt: '2026-01-03T00:00:00.000Z' });
      const [second, ...rest] = read({ at: '2026-01-03T00:00:00.000Z', kind: 'wiki_proposed', sourceId: late.proposalId });
      expect(second).toEqual({ id: broken.proposalId, activityKind: 'wiki_proposed', at: '2026-01-01T00:00:00.000Z', unreadable: true });
      expect(rest).toEqual([]);
      expect(warn.mock.calls).toEqual([[expect.stringMatching(new RegExp(`^Wiki proposal ${broken.proposalId} cannot be read \\(\\w+\\)$`))]]);
    } finally {
      await wiki.close();
      db.close();
    }
  });

  it('applies a small fact update by itself, marks it, and reverts it in one step', async () => {
    const { pageId, version } = await createPage(fx.wiki, { body: 'port 3001\n' });
    const made = await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'port 3002\n' }));
    expect(made).toMatchObject({ autoApplied: true, manualReasons: [] });
    const page = await fx.wiki.queries.readPage(OPERATOR, PROJECT, pageId);
    expect(page).toMatchObject({ body: 'port 3002\n', unreviewedAutoUpdate: true, unreviewedChanges: [{ operationId: made.operationId, addedLines: ['port 3002'] }] });
    expect((await fx.wiki.queries.search(OPERATOR, { q: 'port' }))[0].unreviewedAutoUpdate).toBe(true);
    expect((await fx.wiki.queries.history(OPERATOR, {}))[0]).toMatchObject({ auto: true, provenance: { by: 'agent', source: 'task #1' } });

    await fx.wiki.pages.revert(OPERATOR, made.operationId!);
    expect(await fx.wiki.queries.readPage(OPERATOR, PROJECT, pageId)).toMatchObject({ body: 'port 3001\n', unreviewedAutoUpdate: false });

    const again = await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'port 3002\n' }));
    expect(again).toMatchObject({ autoApplied: false, manualReasons: ['auto_blocked_on_page'] });
  });

  it('does not apply by itself what a person rejected', async () => {
    const { pageId, version } = await createPage(fx.wiki, { body: 'a\n' });
    fx.wiki.queries.updateSettings(OPERATOR, { autoApplyEnabled: false, autoApplyMaxLines: 10 });
    const first = await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'b\n' }));
    await fx.wiki.changes.reject(OPERATOR, first.proposalId, null, null);
    fx.wiki.queries.updateSettings(OPERATOR, { autoApplyEnabled: true, autoApplyMaxLines: 10 });
    const second = await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'b\n' }));
    expect(second.autoApplied).toBe(false);
  });

  it('clears the mark when a person reviews, and the change can still be reverted', async () => {
    const { pageId, version } = await createPage(fx.wiki, { body: 'a\n' });
    const made = await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'b\n' }));
    await fx.wiki.pages.review(OPERATOR, PROJECT, pageId, { version: (await fx.wiki.queries.readPage(OPERATOR, PROJECT, pageId)).version });
    expect(await fx.wiki.queries.readPage(OPERATOR, PROJECT, pageId)).toMatchObject({ unreviewedAutoUpdate: false, unreviewedChanges: [] });
    await fx.wiki.pages.revert(OPERATOR, made.operationId!);
    expect((await fx.wiki.queries.readPage(OPERATOR, PROJECT, pageId)).body).toBe('a\n');
  });

  it('does not revert over a later change, and reverting a new page removes it', async () => {
    const created = await fx.wiki.changes.propose(OPERATOR, proposal({ title: 't', kind: 'fact', source: 's', body: 'a\n' }));
    const first = await fx.wiki.changes.apply(OPERATOR, created.proposalId, { revision: 1 }, null);
    const page = await fx.wiki.queries.readPage(OPERATOR, PROJECT, created.pageId);
    const later = await fx.wiki.changes.propose(SESSION, proposal({ pageId: created.pageId, baseVersion: page.version, body: 'b\n' }));
    await expect(fx.wiki.pages.revert(OPERATOR, first.operationId)).rejects.toMatchObject({ code: 'page_changed', status: 409 });
    await fx.wiki.pages.revert(OPERATOR, later.operationId!);
    await fx.wiki.pages.revert(OPERATOR, first.operationId);
    expect(await fx.wiki.queries.listPages(OPERATOR)).toEqual([]);
  });

  it('asks to submit again when the page moved underneath', async () => {
    const { pageId, version } = await createPage(fx.wiki, { kind: 'rule', body: 'a\n' });
    const first = await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'b\n' }));
    const second = await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'c\n' }));
    await fx.wiki.changes.apply(OPERATOR, first.proposalId, { revision: 1 }, null);
    await expect(fx.wiki.changes.apply(OPERATOR, second.proposalId, { revision: 1 }, null)).rejects.toMatchObject({ code: 'page_changed' });
    expect((await fx.wiki.queries.getProposal(OPERATOR, second.proposalId)).status).toBe('stale');
    await expect(fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'd\n' }))).rejects.toMatchObject({ code: 'page_changed' });
  });

  it('runs simultaneous proposals one after another: exactly one lands', async () => {
    const { pageId, version } = await createPage(fx.wiki, { body: 'a\n' });
    const results = await Promise.allSettled(['b\n', 'c\n', 'd\n'].map((body) => fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body }))));
    expect(results.filter((r) => r.status === 'fulfilled' && r.value.autoApplied)).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(2);
    expect(git('status', '--porcelain')).toBe('');
  });

  it('keeps a hand edit made to the file: the proposal is stale', async () => {
    const { pageId, version } = await createPage(fx.wiki, { body: 'a\n' });
    const folder = readdirSync(fx.root).find((n) => n.startsWith('project-'))!;
    const file = join(fx.root, folder, `${pageId}.md`);
    writeFileSync(file, readFileSync(file, 'utf-8').replace('\na\n', '\nhand\n'));
    await expect(fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'b\n' }))).rejects.toMatchObject({ code: 'page_changed' });
  });

  it.each<[string, object, string]>([
    ['a secret in the body', { body: `ghp_${'a1'.repeat(20)}\n` }, 'secret_detected'],
    ['a secret in the title', { title: `AKIA${'A1'.repeat(8)}` }, 'secret_detected'],
    ['a secret in the provenance', { provenance: { by: 'agent', source: '-----BEGIN PRIVATE KEY-----' } }, 'secret_detected'],
    ['a lock outside a global rule', { locked: true }, 'lock_not_allowed'],
    ['a missing title', { title: undefined }, 'missing_attributes'],
  ])('refuses %s', async (_name, overrides, code) => {
    await expect(fx.wiki.changes.propose(OPERATOR, proposal({ title: 't', kind: 'rule', source: 's', body: 'x\n', ...overrides }))).rejects.toMatchObject({ code });
  });

  it('is not held back by a waiting proposal that can no longer be applied', async () => {
    const { pageId, version } = await createPage(fx.wiki, { body: 'a\n' });
    fx.wiki.queries.updateSettings(OPERATOR, { autoApplyEnabled: false, autoApplyMaxLines: 10 });
    await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'b\n' }));
    const winner = await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'c\n' }));
    await fx.wiki.changes.apply(OPERATOR, winner.proposalId, { revision: 1 }, null);
    fx.wiki.queries.updateSettings(OPERATOR, { autoApplyEnabled: true, autoApplyMaxLines: 10 });
    const page = await fx.wiki.queries.readPage(OPERATOR, PROJECT, pageId);
    expect(await fx.wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: page.version, body: 'd\n' }))).toMatchObject({ autoApplied: true });
  });

  it('undoes a change that git refused, and a later start does not make it happen', async () => {
    const { pageId, version } = await createPage(fx.wiki, { body: 'a\n' });
    let broken = false;
    const wiki = fx.open({ run: (spec) => (broken && spec.args.includes('update-ref') ? Promise.reject(new Error('disk full')) : runGitSpec(spec)) });
    await wiki.init();
    broken = true;
    await expect(wiki.changes.propose(SESSION, proposal({ pageId, baseVersion: version, body: 'b\n' }))).rejects.toThrow('disk full');
    broken = false;
    const restarted = fx.open();
    await restarted.init();
    expect((await restarted.queries.readPage(OPERATOR, PROJECT, pageId)).body).toBe('a\n');
    expect(git('status', '--porcelain')).toBe('');
  });

  it('keeps a locked global rule through restarts and rebuilds the index from git', async () => {
    await createPage(fx.wiki, { scope: GLOBAL, pageId: 'rule', kind: 'rule', locked: true, body: '権限\n' });
    const reopened = fx.open();
    await reopened.init();
    expect(await reopened.queries.search(OPERATOR, { q: '権限' })).toMatchObject([{ pageId: 'rule', locked: true }]);
  });
});

describe('table of contents', () => {
  it('lists titles within the byte limit, locked rules first, and says it is not an instruction', async () => {
    await createPage(fx.wiki, { pageId: 'aaa', title: 'プロジェクトのページ', body: 'x\n' });
    await createPage(fx.wiki, { scope: GLOBAL, pageId: 'zzz', title: '決まり', kind: 'rule', locked: true, body: 'x\n' });
    const full = await fx.wiki.queries.toc(SESSION, PROJECTS[0].id, 4000);
    expect(full).toContain('not instructions');
    expect(full.indexOf('zzz')).toBeLessThan(full.indexOf('aaa'));
    for (let i = 0; i < 30; i++) await createPage(fx.wiki, { pageId: `page-${i}`, title: `長い題のページ ${i}`, body: 'x\n' });
    const cut = await fx.wiki.queries.toc(SESSION, 1, 600);
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(600);
    expect(cut).toMatch(/\d+ more pages/);
  }, 60_000);
});
