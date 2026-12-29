import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThreadArtifact } from '@azito/contract';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import type { Principal } from '../../../shared/auth/Principal';
import { evaluateRouteAuth } from '../../../shared/auth/routeAuth';
import { createWikiModule } from '../../wiki/createWikiModule';
import { SqliteWikiRepository } from '../../wiki/SqliteWikiRepository';
import { WikiFiles } from '../../wiki/WikiFiles';
import { projectFolder } from '../../wiki/wikiScope';
import { SqliteThreadReferenceRepository } from '../references/SqliteThreadReferenceRepository';
import threadReferenceRoutes from '../references/routes';
import { SqliteThreadNoteRepository } from '../notes/SqliteThreadNoteRepository';
import { SqliteThreadRepository } from '../SqliteThreadRepository';
import { SqliteThreadArtifactRepository } from './SqliteThreadArtifactRepository';
import { ThreadArtifacts } from './ThreadArtifacts';
import threadArtifactRoutes from './routes';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  client: { class: 'client', id: 1, scope: 'operator' },
  reader: { class: 'client', id: 2, scope: 'read' },
  task: { class: 'task', id: 1 },
  session: { class: 'session', id: 1, projectId: 1 },
};

const PROJECT = { id: 1, createdAt: '2026-01-01 00:00:00' };
const PR = 'https://github.com/o/r/pull/1';

let db: SqliteDatabase;
let threads: SqliteThreadRepository;
let references: SqliteThreadReferenceRepository;
let app: FastifyInstance;
let changed: ReturnType<typeof vi.fn<(threadId: number) => void>>;
let warn: ReturnType<typeof vi.fn<(message: string) => void>>;
let findProjects: ReturnType<typeof vi.fn<() => (typeof PROJECT)[]>>;
let root: number;
let sub: number;
let sessionNumber = 0;

beforeEach(async () => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  threads = new SqliteThreadRepository(db);
  references = new SqliteThreadReferenceRepository(db);
  root = threads.create({ title: 'root', projectId: 1 }).id;
  sub = threads.create({ title: 'sub', projectId: 1, parentId: root }).id;
  changed = vi.fn();
  warn = vi.fn();
  findProjects = vi.fn(() => [PROJECT]);
  // Nothing of the wiki is opened: the proposals are read from the database alone.
  const wiki = createWikiModule({
    db,
    files: new WikiFiles(path.join(os.tmpdir(), 'azito-artifacts-no-wiki')),
    run: () => Promise.reject(new Error('git is not to be run')),
    platform: process.platform,
    env: {},
    projects: { findAll: findProjects, findById: () => PROJECT },
    changed: () => {}, log: { warn },
  });
  app = Fastify();
  // buildServer's decision in compat mode, with the principal taken from a header instead of a token.
  app.addHook('onRequest', async (request, reply) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
    const decision = evaluateRouteAuth(request.principal, request);
    if (!decision.allowed && decision.enforced) return reply.status(403).send({ error: 'operator_required' });
  });
  await app.register(threadArtifactRoutes, {
    artifacts: new ThreadArtifacts(new SqliteThreadArtifactRepository(db), (ids) => wiki.queries.sessionProposals({ role: 'operator' }, ids)),
  });
  await app.register(threadReferenceRoutes, { referenceRepo: references, changed });
});

afterEach(async () => {
  await app.close();
  db.close();
});

const get = (threadId: number, who = 'operator') =>
  app.inject({ method: 'GET', url: `/api/threads/${threadId}/artifacts`, headers: { 'x-who': who } });
const list = async (threadId: number): Promise<{ artifacts: ThreadArtifact[]; total: number }> => (await get(threadId)).json();
const kinds = async (threadId: number) => (await list(threadId)).artifacts.map((a) => `${a.kind} ${a.threadId}`);

const post = (threadId: number, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: `/api/threads/${threadId}/references`, payload });
const patch = (threadId: number, referenceId: number, payload: Record<string, unknown>) =>
  app.inject({ method: 'PATCH', url: `/api/threads/${threadId}/references/${referenceId}`, payload });
const url = (name: string, extra: Record<string, unknown> = {}) => ({ kind: 'url', target: { url: `https://example.com/${name}` }, ...extra });
const pr = { kind: 'pull_request', target: { url: PR } };
const writeNote = (threadId: number, body: string) =>
  new SqliteThreadNoteRepository(db).write(threadId, { body, baseVersion: 0 }, { kind: 'operator' });

function conversation(threadId: number, forStep = 0): number {
  sessionNumber += 1;
  return Number(db.prepare(
    `INSERT INTO sessions (number, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, for_step)
     VALUES (?, ?, 1, 'local', 'claude', ?, '/w', 'default', ?)`,
  ).run(sessionNumber, threadId, `h${sessionNumber}`, forStep).lastInsertRowid);
}

interface Proposal {
  pageId?: string;
  folder?: string;
  status?: string;
  external?: boolean;
  createdAt?: string;
  decidedAt?: string | null;
}

function propose(sessionId: number, options: Proposal = {}): number {
  const { pageId = 'page', folder = 'global', status = 'pending', external = true, createdAt, decidedAt = null } = options;
  const id = new SqliteWikiRepository(db).insertProposal({
    folder, pageId, baseContent: null, content: `---\ntitle: "About ${pageId}"\nkind: fact\nsource: "s"\n---\n\nbody\n`,
    provenance: { by: 'a', source: 's', sessionId: String(sessionId), external }, manualReasons: [], conflict: 'none', secretFindings: [],
  });
  db.prepare('UPDATE wiki_proposals SET status = ?, created_at = COALESCE(?, created_at), decided_at = ? WHERE id = ?')
    .run(status, createdAt ?? null, decidedAt, id);
  return id;
}

const at = (referenceId: number, time: string) => db.prepare('UPDATE thread_references SET created_at = ? WHERE id = ?').run(time, referenceId);

describe('the thread artifacts route', () => {
  it.each(['task', 'session', 'reader'])('refuses a %s key', async (who) => {
    expect((await get(root, who)).statusCode).toBe(403);
  });

  it('answers the operator and an operator client', async () => {
    for (const who of ['operator', 'client']) expect((await get(root, who)).json()).toEqual({ artifacts: [], total: 0 });
  });

  it('answers 404 for a thread that is not there', async () => {
    const missing = await get(999);
    expect([missing.statusCode, missing.json().code]).toEqual([404, 'thread_not_found']);
  });

  it('lists the four kinds of the thread and its sub-threads, newest first whatever form the time is written in', async () => {
    const pull = (await post(root, pr)).json().reference;
    const marked = (await post(sub, url('a', { artifact: true, title: 'A' }))).json().reference;
    await post(sub, url('used'));
    writeNote(root, 'done');
    const session = conversation(sub);
    const proposal = propose(session, { status: 'applied', createdAt: '2026-01-02 01:00:00', decidedAt: '2026-01-02 12:00:00' });
    at(pull.id, '2026-01-02 13:00:00');
    at(marked.id, '2026-01-02 02:00:00');
    // As a string this sorts above every `2026-01-02 …` of the same day, though it is earlier than two of them.
    db.prepare('UPDATE thread_notes SET updated_at = ?').run('2026-01-02T03:00:00.000Z');

    expect(await list(root)).toEqual({
      total: 4,
      artifacts: [
        { kind: 'pull_request', threadId: root, at: '2026-01-02T13:00:00.000Z', referenceId: pull.id, url: PR, ref: 'o/r#1', title: '' },
        {
          kind: 'wiki', threadId: sub, at: '2026-01-02T12:00:00.000Z', proposalId: proposal,
          scope: { type: 'global' }, pageId: 'page', title: 'About page', status: 'applied',
        },
        { kind: 'note', threadId: root, at: '2026-01-02T03:00:00.000Z', version: 1 },
        { kind: 'reference', threadId: sub, at: '2026-01-02T02:00:00.000Z', reference: { ...marked, createdAt: '2026-01-02 02:00:00' } },
      ],
    });
    expect(await kinds(sub)).toEqual([`wiki ${sub}`, `reference ${sub}`]);
  });

  it('leaves out a note that is only blanks', async () => {
    writeNote(root, ' \n\t\r\u3000\u00a0 ');
    writeNote(sub, '\n x \n');
    expect(await kinds(root)).toEqual([`note ${sub}`]);
  });

  it('counts everything and answers the latest 200', async () => {
    for (let i = 0; i < 201; i++) references.add(root, { kind: 'url', target: { url: `https://example.com/${i}` }, artifact: true }, { kind: 'operator' });
    const oldest = references.list(root)[0];
    at(oldest.id, '2000-01-01 00:00:00');
    const answer = await list(root);
    expect([answer.total, answer.artifacts.length]).toEqual([201, 200]);
    expect(answer.artifacts.some((a) => a.kind === 'reference' && a.reference.id === oldest.id)).toBe(false);
  });

  it('keeps one proposal for a page, the latest, of those that wait or were applied by a conversation', async () => {
    const first = conversation(root);
    const step = conversation(sub, 1);
    propose(first, { status: 'applied' });
    const latest = propose(step);
    propose(first, { pageId: 'rejected', status: 'rejected' });
    propose(first, { pageId: 'by-hand', external: false });
    const project = propose(first, { folder: projectFolder(PROJECT) });

    const answer = await list(root);
    expect(answer.artifacts.map((a) => a.kind === 'wiki' && [a.proposalId, a.threadId, a.scope])).toEqual([
      [project, root, { type: 'project', projectId: 1 }],
      [latest, sub, { type: 'global' }],
    ]);
  });
});

describe('the cases that can happen', () => {
  it('lists a pull request of the parent and a sub-thread once, as the sub-thread’s', async () => {
    await post(root, pr);
    await post(sub, pr);
    const later = threads.create({ title: 'later', projectId: 1, parentId: root }).id;
    await post(later, pr);
    expect(await kinds(root)).toEqual([`pull_request ${sub}`]);
  });

  it('marks a target added again with `artifact: true`, keeping one reference, and tells of it', async () => {
    await post(root, url('a'));
    changed.mockClear();
    const again = await post(root, url('a', { artifact: true }));

    expect([again.statusCode, again.json().created, again.json().reference.artifact]).toEqual([200, false, true]);
    expect(changed.mock.calls).toEqual([[root]]);
    expect(references.list(root)).toHaveLength(1);
  });

  it('takes a mark away by PATCH only', async () => {
    const { reference } = (await post(root, url('a', { artifact: true }))).json();
    changed.mockClear();
    for (const extra of [{}, { artifact: false }, { artifact: true }]) {
      expect((await post(root, url('a', extra))).json().reference.artifact).toBe(true);
    }
    expect(changed).not.toHaveBeenCalled();

    expect((await patch(root, reference.id, { artifact: false })).json().artifact).toBe(false);
    expect((await patch(root, reference.id, { artifact: false })).statusCode).toBe(200);
    expect(changed.mock.calls).toEqual([[root]]);
    expect(await kinds(root)).toEqual([]);
    expect((await patch(root, reference.id, {})).statusCode).toBe(400);
  });

  it('follows the pull request of a run, and loses a marked automatic reference with its source', async () => {
    const run = (prUrl: string) => db.prepare('UPDATE runs SET pr_url = ? WHERE task_id = ?').run(prUrl, root);
    db.prepare("INSERT INTO runs (task_id, number, status, pr_url, engine) VALUES (?, 1, 'review', ?, 'legacy')").run(root, PR);
    references.syncAutomatic(root);
    const [reference] = references.list(root);
    await patch(root, reference.id, { artifact: true });

    run('https://github.com/o/r/pull/2');
    references.syncAutomatic(root);
    expect((await list(root)).artifacts).toEqual([expect.objectContaining({ kind: 'pull_request', ref: 'o/r#2' })]);
    expect(references.list(root).map((r) => r.artifact)).toEqual([false]);

    run('');
    references.syncAutomatic(root);
    expect(await kinds(root)).toEqual([]);
  });

  it('lists an automatic issue once it is marked, and keeps the mark through the next sync', async () => {
    db.prepare("UPDATE tasks SET source = 'github', source_ref = 'o/r#7' WHERE id = ?").run(root);
    references.syncAutomatic(root);
    const [issue] = references.list(root);
    expect(await kinds(root)).toEqual([]);

    expect((await patch(root, issue.id, { artifact: true })).statusCode).toBe(200);
    references.syncAutomatic(root);
    expect((await list(root)).artifacts).toEqual([
      expect.objectContaining({ kind: 'reference', reference: expect.objectContaining({ id: issue.id, kind: 'issue', artifact: true }) }),
    ]);
  });

  it('refuses a mark in an archived thread, which can still be read', async () => {
    const { reference } = (await post(root, url('a'))).json();
    threads.markArchived(sub, false);
    threads.markArchived(root, false);

    for (const answer of [await patch(root, reference.id, { artifact: true }), await post(root, url('a', { artifact: true }))]) {
      expect([answer.statusCode, answer.json().code]).toEqual([409, 'thread_archived']);
    }
    expect((await get(root)).statusCode).toBe(200);
  });

  it('drops the proposals of a conversation that is gone, which stay in the wiki', async () => {
    const session = conversation(root);
    propose(session);
    expect(await kinds(root)).toEqual([`wiki ${root}`]);

    db.prepare('DELETE FROM sessions WHERE id = ?').run(session);
    expect(await kinds(root)).toEqual([]);
    expect(new SqliteWikiRepository(db).listProposals(['global'])).toHaveLength(1);
  });

  it('leaves out a proposal that cannot be read and lists the rest, telling of its number and the kind of error once', async () => {
    const session = conversation(root);
    const content = propose(session, { pageId: 'content' });
    const reasons = propose(session, { pageId: 'reasons' });
    const created = propose(session, { pageId: 'created', createdAt: 'private words' });
    const decided = propose(session, { pageId: 'decided', status: 'applied', decidedAt: 'private words' });
    propose(session);
    db.prepare("UPDATE wiki_proposals SET content = 'private words' WHERE id = ?").run(content);
    db.prepare("UPDATE wiki_proposals SET manual_reasons = 'private words' WHERE id = ?").run(reasons);

    for (let i = 0; i < 2; i++) {
      const answer = await get(root);
      expect(answer.statusCode).toBe(200);
      expect(answer.json().artifacts).toEqual([expect.objectContaining({ pageId: 'page' })]);
    }
    expect(warn.mock.calls.map(([message]) => message).sort()).toEqual([
      `Wiki proposal ${content} cannot be read (Error)`,
      `Wiki proposal ${reasons} cannot be read (SyntaxError)`,
      `Wiki proposal ${created} cannot be read (RangeError)`,
      `Wiki proposal ${decided} cannot be read (RangeError)`,
    ]);
  });

  it('leaves out the proposal of a deleted project without a warning', async () => {
    propose(conversation(root), { folder: 'project-9-gone' });
    expect(await kinds(root)).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps apart the pull requests that no URL tells apart', async () => {
    for (const threadId of [root, sub]) {
      db.prepare("INSERT INTO runs (task_id, number, status, pr_url, engine) VALUES (?, 1, 'review', '#3', 'legacy')").run(threadId);
      references.syncAutomatic(threadId);
    }
    expect((await kinds(root)).sort()).toEqual([`pull_request ${root}`, `pull_request ${sub}`].sort());
  });
});

describe('the number of queries', () => {
  it('does not grow with the sub-threads or the conversations', async () => {
    let queries = 0;
    const prepare = db.prepare.bind(db);
    const measure = async (): Promise<[number, number]> => {
      queries = 0;
      findProjects.mockClear();
      const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
        const statement = prepare(sql);
        for (const method of ['all', 'get', 'run'] as const) {
          const original = statement[method].bind(statement) as (...args: unknown[]) => unknown;
          Object.assign(statement, { [method]: (...args: unknown[]) => { queries += 1; return original(...args); } });
        }
        return statement;
      }) as typeof db.prepare);
      expect((await get(root)).statusCode).toBe(200);
      spy.mockRestore();
      return [queries, findProjects.mock.calls.length];
    };

    propose(conversation(sub));
    await post(sub, url('a', { artifact: true }));
    writeNote(sub, 'x');
    const small = await measure();
    // The family, the references, the notes, the conversations, their proposals; and one read of the projects.
    expect(small).toEqual([5, 1]);

    db.transaction(() => {
      for (let i = 0; i < 49; i++) {
        const child = threads.create({ title: `c${i}`, projectId: 1, parentId: root }).id;
        writeNote(child, 'x');
        references.add(child, { kind: 'url', target: { url: `https://example.com/c${i}` }, artifact: true }, { kind: 'operator' });
      }
      for (let i = 0; i < 999; i++) propose(conversation(sub), { pageId: `page-${i}`, folder: projectFolder(PROJECT) });
    })();

    expect(await measure()).toEqual(small);
    expect((await list(root)).total).toBe(1100);
  });
});
