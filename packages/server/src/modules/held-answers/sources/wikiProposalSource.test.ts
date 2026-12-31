// Held answers to proposals of a real wiki (database and git).
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wikiProposalAnswerSchema } from '@azito/contract';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { GitNotFoundError } from '../../../shared/exec/commandSpec';
import { createSecretFileGuard } from '../../../shared/os/secretFileGuard';
import type { SessionPlace } from '../../sessions/SqliteSessionRepository';
import { createFixture, createPage, OPERATOR, proposal, type WikiFixture } from '../../wiki/testing/wikiFixture';
import type { WikiModule } from '../../wiki/createWikiModule';
import type { ProposalInput } from '../../wiki/wikiTypes';
import { HeldAnswerService } from '../HeldAnswerService';
import { SqliteHeldAnswerRepository } from '../SqliteHeldAnswerRepository';
import { FakeClock } from '../testing/fakeClock';
import { wikiProposalSource, type WikiProposalAnswer } from './wikiProposalSource';

vi.setConfig({ testTimeout: 60_000 });

let fx: WikiFixture;
let db: SqliteDatabase;
let clock: FakeClock;
let conversations: Map<number, SessionPlace>;
let source: ReturnType<typeof wikiProposalSource>;
let warnings: string[];
let service: HeldAnswerService;

function over(wiki: WikiModule): void {
  source = wikiProposalSource({
    wiki, warn: (message) => warnings.push(message),
    sessions: { placesOf: (ids) => new Map(ids.flatMap((id) => (conversations.has(id) ? [[id, conversations.get(id)!]] : []))) },
  });
  service = new HeldAnswerService({
    repo: new SqliteHeldAnswerRepository(db), sources: { action: source, session_request: source, wiki_proposal: source, run_decision: source, execution_approval: source, run_step: source, run_item: source, automation_fire: source },
    blocked: () => null, clock, delayMs: 5000, changed: () => {}, warn: () => {},
  });
}

beforeEach(() => {
  fx = createFixture();
  db = openDatabase(`${fx.dir}/data.db`, { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  clock = new FakeClock();
  conversations = new Map();
  warnings = [];
  over(fx.wiki);
});

afterEach(async () => {
  service.stop();
  db.close();
  await fx.dispose();
});

async function page(body = 'a\n', kind: ProposalInput['kind'] = 'rule'): Promise<string> {
  return (await createPage(fx.wiki, { pageId: 'p', kind, body })).version;
}

async function propose(body: string, extra: Partial<ProposalInput> = {}): Promise<string> {
  const { version } = await fx.wiki.queries.readPage(OPERATOR, { type: 'project', projectId: 1 }, 'p');
  return String((await fx.wiki.changes.propose(OPERATOR, proposal({ pageId: 'p', baseVersion: version, body, ...extra }))).proposalId);
}

const hold = (itemId: string, answer: unknown, openedDetail?: boolean, rev = source.read(itemId)!.rev) => (
  service.hold({ id: randomUUID(), source: 'wiki_proposal', itemId, rev, answer, openedDetail }, OPERATOR_PRINCIPAL).answer
);

async function sent(id: string): Promise<{ state: string; reason_code: string | null }> {
  await clock.advance(5000);
  const read = () => db.prepare('SELECT state, reason_code FROM held_answers WHERE id = ?').get(id) as { state: string; reason_code: string | null };
  await vi.waitFor(() => expect(['sent', 'returned']).toContain(read().state), { timeout: 30_000 });
  return read();
}

const APPLY: WikiProposalAnswer = { action: 'apply' };
const REJECT: WikiProposalAnswer = { action: 'reject' };
const body = async () => (await fx.wiki.queries.readPage(OPERATOR, { type: 'project', projectId: 1 }, 'p')).body;

describe('the proposals as a source', () => {
  it('lists a waiting proposal with both choices, which the check takes', async () => {
    await page();
    const id = await propose('b\n');
    const [item] = source.list();
    expect(item).toMatchObject({
      source: 'wiki_proposal', itemId: id, kind: 'confirm', open: true, rev: '1', irreversible: false, openFirst: false,
      title: 'Page', projectId: 1, threadId: null, sessionId: null,
    });
    expect(item.choices.map((choice) => [choice.id, choice.label, choice.labelKey])).toEqual([['apply', '反映', 'apply'], ['reject', '見送り', 'reject']]);
    expect(item.commentable).toBeNull();
    for (const choice of item.choices) {
      expect(() => source.check(id, wikiProposalAnswerSchema.parse(choice.answer))).not.toThrow();
    }
  });

  it.each<[string, () => Promise<string>, Record<string, boolean>]>([
    ['something that looks like a secret', async () => { await page(); return propose('password = hunter2hunter2\n'); }, { acknowledgeSecrets: true }],
    ['a conflict that is not ruled out', async () => { await page(); return propose('b\n', { conflict: 'unknown' }); }, {}],
    ['an automatic update nobody saw', async () => {
      await page('a\n', 'fact');
      await propose('a\nbad\n');
      return propose('b\nbad\n', { conflict: 'unknown' });
    }, { confirmUnseen: true }],
  ])('has %s opened first, and its choice carries what the apply needs', async (_name, make, flags) => {
    const id = await make();
    const item = source.read(id)!;
    expect(item.openFirst).toBe(true);
    expect(item.choices[0].answer).toEqual({ action: 'apply', ...flags });
    expect(() => source.check(id, item.choices[0].answer as WikiProposalAnswer)).not.toThrow();
    expect(() => hold(id, item.choices[0].answer)).toThrow(expect.objectContaining({ status: 409, code: 'open_detail_first' }));
    const held = hold(id, item.choices[0].answer, true);
    expect(await sent(held.id)).toMatchObject({ state: 'sent' });
  });

  it('refuses at once an apply without the confirmation it needs', async () => {
    await page();
    const id = await propose('password = hunter2hunter2\n');
    expect(() => hold(id, APPLY, true)).toThrow(expect.objectContaining({ status: 400, code: 'secret_acknowledgement_required' }));
  });

  it.each<[WikiProposalAnswer, string, string]>([[APPLY, 'applied', 'b\n'], [REJECT, 'rejected', 'a\n']])(
    'gives %o once', async (answer, status, after) => {
      await page();
      const id = await propose('b\n');
      const held = hold(id, answer);
      expect(await sent(held.id)).toMatchObject({ state: 'sent' });
      expect(source.read(id)).toMatchObject({ open: false });
      expect(source.list()).toEqual([]);
      expect(fx.wiki.queries.proposalById(Number(id))!.status).toBe(status);
      await expect(source.answer(id, { rev: '1', answer, answerId: held.id, actor: OPERATOR_PRINCIPAL })).resolves.toBeUndefined();
      expect(await body()).toBe(after);
    },
  );

  it.each<[string, () => Promise<unknown>]>([
    ['applied', () => fx.wiki.changes.apply(OPERATOR, 2, { revision: 1 }, null)],
    ['refused', () => fx.wiki.changes.reject(OPERATOR, 2, null, null)],
  ])('returns the answer when the proposal was %s directly meanwhile', async (_name, direct) => {
    await page();
    const held = hold(await propose('b\n'), APPLY);
    await direct();
    expect(await sent(held.id)).toEqual({ state: 'returned', reason_code: 'already_answered' });
  });

  it.each([APPLY, REJECT])('returns %o as changed when another proposal of the page went in first', async (second) => {
    await page('one\n\ntwo\n\nthree\n');
    const first = await propose('ONE\n\ntwo\n\nthree\n');
    const other = await propose('one\n\ntwo\n\nTHREE\n');
    const a = hold(first, APPLY);
    const b = hold(other, second);
    await clock.advance(5000);
    await vi.waitFor(() => expect(service.list()).toMatchObject([{ id: b.id, state: 'returned', reasonCode: 'changed' }]), { timeout: 30_000 });
    expect(a.id).not.toBe(b.id);
    expect(source.read(other)).toMatchObject({ open: true, rev: '2' });
  });

  it('returns an apply when an update nobody saw came after it was looked at', async () => {
    await page('a\n', 'fact');
    await propose('a\nbad\n');
    const id = await propose('b\nbad\n', { conflict: 'unknown' });
    db.prepare("UPDATE wiki_operations SET reviewed_at = datetime('now') WHERE auto = 1").run();
    const held = hold(id, source.read(id)!.choices[0].answer, true);
    db.prepare('UPDATE wiki_operations SET reviewed_at = NULL WHERE auto = 1').run();
    expect(await sent(held.id)).toEqual({ state: 'returned', reason_code: 'unseen_updates_not_confirmed' });
    expect(source.read(id)!.choices[0].answer).toEqual({ action: 'apply', confirmUnseen: true });
  });

  it('still lists when Git cannot be run, and returns an apply', async () => {
    await page();
    const id = await propose('b\n');
    service.stop();
    over(fx.open({ run: () => Promise.reject(new GitNotFoundError('git is not installed')) }));
    expect(source.list()).toMatchObject([{ itemId: id }]);
    const held = hold(id, APPLY);
    expect(await sent(held.id)).toEqual({ state: 'returned', reason_code: 'wiki_unavailable' });
  });

  it('leaves out what is of a project that is gone', async () => {
    await page();
    const id = await propose('b\n');
    service.stop();
    over(fx.open({ projects: [] }));
    expect(source.list()).toEqual([]);
    expect(source.read(id)).toBeNull();
  });

  it('takes its thread from its conversation, is hidden while that is archived, and stays when it is gone', async () => {
    await page();
    const id = await propose('b\n', { provenance: { by: 'agent', source: 'chat', sessionId: '7' } });
    conversations.set(7, { id: 7, taskId: 3, archivedAt: null });
    expect(source.list()).toMatchObject([{ itemId: id, threadId: 3, sessionId: 7 }]);
    conversations.set(7, { id: 7, taskId: 3, archivedAt: '2026-01-01 00:00:00' });
    expect(source.list()).toEqual([]);
    conversations.delete(7);
    expect(source.list()).toMatchObject([{ itemId: id, threadId: null, sessionId: null }]);
  });

  it.each(["content = '---'", "secret_findings = 'secret-broken'"])('is listed without the one whose %s, and tells of it once', async (broken) => {
    await page('one\n\ntwo\n\nthree\n');
    const first = await propose('ONE\n\ntwo\n\nthree\n');
    const other = await propose('one\n\ntwo\n\nTHREE\n');
    db.prepare(`UPDATE wiki_proposals SET ${broken} WHERE id = ?`).run(Number(first));
    expect(source.list().map((item) => item.itemId)).toEqual([other]);
    expect(source.list()).toHaveLength(1);
    expect(warnings).toEqual([expect.stringMatching(new RegExp(`^\\[waiting-items\\] wiki proposal ${first} cannot be read \\(\\w*Error\\)$`))]);
  });
});
