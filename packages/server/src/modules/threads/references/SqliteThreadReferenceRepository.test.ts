import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddReferenceBody } from '@azito/contract';
import { openDatabase, type SqliteDatabase } from '../../../shared/db/Database';
import { SqliteThreadRepository } from '../SqliteThreadRepository';
import { SqliteThreadReferenceRepository } from './SqliteThreadReferenceRepository';

let db: SqliteDatabase;
let threads: SqliteThreadRepository;
let repo: SqliteThreadReferenceRepository;
let threadId: number;

const BY = { kind: 'operator' } as const;
const page = (url: string): AddReferenceBody => ({ kind: 'url', target: { url } });
const refusal = (code: string) => expect.objectContaining({ code });

beforeEach(() => {
  db = openDatabase(':memory:');
  threads = new SqliteThreadRepository(db);
  repo = new SqliteThreadReferenceRepository(db);
  // A thread with no project.
  threadId = threads.create({ title: 't', projectId: null }).id;
});

afterEach(() => db.close());

describe('SqliteThreadReferenceRepository', () => {
  it('returns archived issue threads with an explicit archived marker and distinguishes self-hosted issue URLs', () => {
    const archived = threads.create({ title: 'Archived', projectId: null }).id;
    repo.add(threadId, { kind: 'issue', target: { url: 'https://git.example.test/group/repo/issues/3' }, title: 'Self hosted' }, BY);
    repo.add(archived, { kind: 'issue', target: { url: 'https://git.example.test/group/repo/issues/3' }, title: 'Archived issue' }, BY);
    threads.markArchived(archived, false);
    expect(repo.findIssueThreads('https://git.example.test/group/repo/issues/3')).toEqual([
      { id: threadId, title: 't', archived: false }, { id: archived, title: 'Archived', archived: true },
    ]);
  });

  it('finds an issue by its URL whether it was written as an issue, as a URL or, of gitlab.com, as a ref', () => {
    const url = 'https://gitlab.example.test/acme/repo/-/work_items/12';
    repo.add(threadId, { kind: 'url', target: { url } }, BY);
    expect(repo.findIssueThreads(url).map((thread) => thread.id)).toEqual([threadId]);
    repo.add(threadId, { kind: 'issue', target: { provider: 'gitlab', ref: 'group/repo#7' } }, BY);
    expect(repo.findIssueThreads('https://gitlab.com/group/repo/-/issues/7').map((thread) => thread.id)).toEqual([threadId]);
    expect(repo.findIssueThreads('https://gitlab.example.test/group/repo/-/issues/7')).toEqual([]);
  });

  it('holds one reference per target and returns the earlier one, in the order added', () => {
    const first = repo.add(threadId, { ...page('https://example.com/a'), title: 'A' }, BY);
    const again = repo.add(threadId, { ...page('https://example.com/a'), title: 'other' }, { kind: 'session', sessionId: 3 });
    repo.add(threadId, page('https://example.com/b'), { kind: 'session', sessionId: 3 });

    expect(first.created).toBe(true);
    expect(again).toEqual({ created: false, changed: false, reference: first.reference });
    expect(repo.list(threadId).map((r) => [r.title, r.createdBy])).toEqual([
      ['A', { kind: 'operator', id: null }],
      ['', { kind: 'session', id: 3 }],
    ]);
  });

  it('changes and removes a reference of this thread only', () => {
    const other = threads.create({ title: 'o', projectId: null }).id;
    const { reference } = repo.add(threadId, page('https://example.com/a'), BY);

    expect(() => repo.update(other, reference.id, { title: 'x' })).toThrow(refusal('reference_not_found'));
    expect(() => repo.remove(other, reference.id)).toThrow(refusal('reference_not_found'));
    expect(repo.update(threadId, reference.id, { title: 'x' })).toMatchObject({ changed: true, reference: { title: 'x', artifact: false } });
    expect(repo.update(threadId, reference.id, { artifact: true })).toMatchObject({ changed: true, reference: { title: 'x', artifact: true } });
    expect(repo.update(threadId, reference.id, { title: 'x' })).toMatchObject({ changed: false, reference: { artifact: true } });
    repo.remove(threadId, reference.id);
    expect(() => repo.remove(threadId, reference.id)).toThrow(refusal('reference_not_found'));
  });

  it('lets an automatic reference be renamed, not removed', () => {
    db.prepare("UPDATE tasks SET source = 'github', source_ref = 'o/r#1' WHERE id = ?").run(threadId);
    repo.syncAutomatic(threadId);
    repo.syncAutomatic(threadId);
    const [issue, ...rest] = repo.list(threadId);

    expect(rest).toEqual([]);
    expect(repo.update(threadId, issue.id, { title: 'the issue' }).reference.title).toBe('the issue');
    expect(() => repo.remove(threadId, issue.id)).toThrow(refusal('automatic_reference'));
    expect(repo.add(threadId, page('https://github.com/O/R/issues/1'), BY)).toMatchObject({ created: false, reference: { id: issue.id } });
  });

  it('refuses every change to an archived thread, which can still be read', () => {
    const { reference } = repo.add(threadId, page('https://example.com/a'), BY);
    threads.markArchived(threadId, false);

    expect(() => repo.add(threadId, page('https://example.com/b'), BY)).toThrow(refusal('thread_archived'));
    expect(() => repo.update(threadId, reference.id, { title: 'x' })).toThrow(refusal('thread_archived'));
    expect(() => repo.remove(threadId, reference.id)).toThrow(refusal('thread_archived'));
    expect(repo.list(threadId)).toEqual([reference]);
  });

  it('refuses a thread that is not there', () => {
    expect(() => repo.list(999)).toThrow(refusal('thread_not_found'));
    expect(() => repo.add(999, page('https://example.com/a'), BY)).toThrow(refusal('thread_not_found'));
  });

  it('takes a thread or a window only when it is there, and keeps the reference after it is gone', () => {
    const other = threads.create({ title: 'o', projectId: null }).id;
    const thread = (id: number): AddReferenceBody => ({ kind: 'thread', target: { threadId: id } });
    const window = (number: number): AddReferenceBody => ({ kind: 'window', target: { number } });
    db.prepare("INSERT INTO windows (id, owner_type, task_id, server_name, tmux_target) VALUES (7, 'task', ?, 'local', 'ws:w')").run(threadId);
    db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
    db.prepare(
      "INSERT INTO sessions (number, project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (8, 1, 'local', 'claude', 'h', '/w', 'default')",
    ).run();

    expect(() => repo.add(threadId, thread(threadId), BY)).toThrow(refusal('self_reference'));
    expect(() => repo.add(threadId, thread(999), BY)).toThrow(refusal('target_not_found'));
    expect(() => repo.add(threadId, window(9), BY)).toThrow(refusal('target_not_found'));
    repo.add(threadId, thread(other), BY);
    repo.add(threadId, window(7), BY);
    repo.add(threadId, window(8), BY);
    db.prepare('DELETE FROM tasks WHERE id = ?').run(other);

    expect(repo.list(threadId).map((r) => r.kind)).toEqual(['thread', 'window', 'window']);
  });

  it('stops at 500 by hand, while automatic ones are still made', () => {
    for (let i = 0; i < 500; i++) repo.add(threadId, page(`https://example.com/${i}`), BY);

    expect(() => repo.add(threadId, page('https://example.com/next'), BY)).toThrow(refusal('reference_limit'));
    expect(repo.add(threadId, page('https://example.com/0'), BY).created).toBe(false);
    db.prepare("UPDATE tasks SET source = 'github', source_ref = 'o/r#1' WHERE id = ?").run(threadId);
    repo.syncAutomatic(threadId);
    expect(repo.list(threadId)).toHaveLength(501);
  });
});
