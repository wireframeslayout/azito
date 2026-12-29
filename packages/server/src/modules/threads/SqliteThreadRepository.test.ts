import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { ThreadError } from './Thread';

let db: SqliteDatabase;
let repo: SqliteThreadRepository;

beforeEach(() => {
  db = openDatabase(':memory:');
  repo = new SqliteThreadRepository(db);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one'), (2, 'two', 'two')").run();
});

afterEach(() => db.close());

function addSession(taskId: number | null, harnessSessionId: string, projectId = 1): number {
  const made = db
    .prepare(
      "INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (?, ?, 'local', 'claude', ?, '/work', 'default')",
    )
    .run(taskId, projectId, harnessSessionId);
  return Number(made.lastInsertRowid);
}

function expectThreadError(fn: () => void, code: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ThreadError);
    expect((err as ThreadError).code).toBe(code);
    return;
  }
  throw new Error(`expected ThreadError ${code}`);
}

describe('SqliteThreadRepository.create', () => {
  it('treats ordinary task rows as not found at every thread boundary', () => {
    const ordinary = Number(db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 'ordinary task')").run().lastInsertRowid);
    expect(repo.find(ordinary)).toBeNull();
    expect(repo.list().map(({ id }) => id)).not.toContain(ordinary);
    expectThreadError(() => repo.rename(ordinary, 'Changed'), 'thread_not_found');
    expectThreadError(() => repo.markArchived(ordinary, false), 'thread_not_found');
    expectThreadError(() => repo.setMainSession(ordinary, null), 'thread_not_found');
    expectThreadError(() => repo.create({ title: 'Child', projectId: 1, parentId: ordinary }), 'parent_not_found');
  });

  it('creates a cross-project root thread with no project and no parent', () => {
    const thread = repo.create({ title: 'Cross-project', projectId: null });
    expect(thread).toMatchObject({ title: 'Cross-project', projectId: null, parentId: null, mainSessionId: null });
    expect(thread.createdAt).toEqual(expect.any(String));
    expect(thread.updatedAt).toEqual(expect.any(String));
    expect(repo.find(thread.id)).toEqual(thread);
  });

  it('creates a project thread and a child of a root thread', () => {
    const parent = repo.create({ title: 'Parent', projectId: 1 });
    const child = repo.create({ title: 'Child', projectId: 1, parentId: parent.id });
    expect(parent).toMatchObject({ projectId: 1, parentId: null });
    expect(child).toMatchObject({ projectId: 1, parentId: parent.id });
  });

  it('accepts a child under a cross-project root thread', () => {
    const parent = repo.create({ title: 'Root', projectId: null });
    const child = repo.create({ title: 'Child', projectId: 2, parentId: parent.id });
    expect(child).toMatchObject({ projectId: 2, parentId: parent.id });
  });

  it('rejects a missing parent with parent_not_found', () => {
    expectThreadError(() => repo.create({ title: 'Child', projectId: 1, parentId: 999 }), 'parent_not_found');
  });

  it('rejects a child under an archived parent with parent_archived, and allows it again after unarchive', () => {
    const parent = repo.create({ title: 'Parent', projectId: 1 });
    repo.markArchived(parent.id, false);
    expectThreadError(() => repo.create({ title: 'Child', projectId: 1, parentId: parent.id }), 'parent_archived');
    repo.markUnarchived(parent.id);
    const child = repo.create({ title: 'Child', projectId: 1, parentId: parent.id });
    expect(child.parentId).toBe(parent.id);
  });

  it('rejects a grandchild with too_deep', () => {
    const root = repo.create({ title: 'Root', projectId: 1 });
    const child = repo.create({ title: 'Child', projectId: 1, parentId: root.id });
    expectThreadError(() => repo.create({ title: 'Grandchild', projectId: 1, parentId: child.id }), 'too_deep');
  });

  it('rejects a child without a project with project_required', () => {
    const parent = repo.create({ title: 'Parent', projectId: 1 });
    expectThreadError(() => repo.create({ title: 'Child', projectId: null, parentId: parent.id }), 'project_required');
  });

  it('rejects an unknown project with project_not_found instead of a foreign key error', () => {
    expectThreadError(() => repo.create({ title: 'Orphan project', projectId: 999 }), 'project_not_found');
    const parent = repo.create({ title: 'Parent', projectId: 1 });
    expectThreadError(() => repo.create({ title: 'Child', projectId: 999, parentId: parent.id }), 'project_not_found');
  });
});

describe('SqliteThreadRepository.delete side effects', () => {
  it('keeps a child with no parent when the parent row is deleted', () => {
    const parent = repo.create({ title: 'Parent', projectId: 1 });
    const child = repo.create({ title: 'Child', projectId: 1, parentId: parent.id });
    db.prepare('DELETE FROM tasks WHERE id = ?').run(parent.id);
    expect(repo.find(child.id)?.parentId).toBeNull();
  });

  it('clears mainSessionId when the session is deleted', () => {
    const thread = repo.create({ title: 'Thread', projectId: 1 });
    const sessionId = addSession(thread.id, 'hs-delete');
    repo.setMainSession(thread.id, sessionId);
    expect(repo.find(thread.id)?.mainSessionId).toBe(sessionId);
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    expect(repo.find(thread.id)?.mainSessionId).toBeNull();
  });
});

describe('SqliteThreadRepository.setMainSession', () => {
  it('sets and clears the conversation that belongs to the thread', () => {
    const thread = repo.create({ title: 'Thread', projectId: 1 });
    const sessionId = addSession(thread.id, 'hs-own');
    repo.setMainSession(thread.id, sessionId);
    expect(repo.find(thread.id)?.mainSessionId).toBe(sessionId);
    repo.setMainSession(thread.id, null);
    expect(repo.find(thread.id)?.mainSessionId).toBeNull();
  });

  it('rejects a missing thread with thread_not_found', () => {
    expectThreadError(() => repo.setMainSession(999, null), 'thread_not_found');
  });

  it('rejects a missing session with session_not_found', () => {
    const thread = repo.create({ title: 'Thread', projectId: 1 });
    expectThreadError(() => repo.setMainSession(thread.id, 999), 'session_not_found');
  });

  it('rejects a session of another thread or of no thread with session_not_in_thread', () => {
    const thread = repo.create({ title: 'Thread', projectId: 1 });
    const other = repo.create({ title: 'Other', projectId: 1 });
    const otherSession = addSession(other.id, 'hs-other');
    const looseSession = addSession(null, 'hs-loose');
    expectThreadError(() => repo.setMainSession(thread.id, otherSession), 'session_not_in_thread');
    expectThreadError(() => repo.setMainSession(thread.id, looseSession), 'session_not_in_thread');
  });
});

describe('SqliteThreadRepository.rename', () => {
  it('changes the title and rejects a missing thread with thread_not_found', () => {
    const thread = repo.create({ title: 'Old', projectId: 1 });
    repo.rename(thread.id, 'New');
    expect(repo.find(thread.id)?.title).toBe('New');
    expectThreadError(() => repo.rename(999, 'X'), 'thread_not_found');
  });
});

describe('SqliteThreadRepository archive fields', () => {
  it('reads archivedAt and archivedWithParent and defaults them for a new thread', () => {
    const thread = repo.create({ title: 'Thread', projectId: 1 });
    expect(thread).toMatchObject({ archivedAt: null, archivedWithParent: false });
    expect(repo.find(thread.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
  });

  it('marks archived, keeps the existing archived_at, and marks unarchived', () => {
    const thread = repo.create({ title: 'Thread', projectId: 1 });
    repo.markArchived(thread.id, false);
    const first = repo.find(thread.id)!;
    expect(first.archivedAt).toEqual(expect.any(String));
    expect(first.archivedWithParent).toBe(false);

    db.prepare("UPDATE tasks SET archived_at = '2025-01-01 00:00:00' WHERE id = ?").run(thread.id);
    repo.markArchived(thread.id, true);
    expect(repo.find(thread.id)).toMatchObject({ archivedAt: '2025-01-01 00:00:00', archivedWithParent: true });

    repo.markUnarchived(thread.id);
    expect(repo.find(thread.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
  });

  it('sets and clears only archivedWithParent', () => {
    const thread = repo.create({ title: 'Thread', projectId: 1 });
    repo.markArchived(thread.id, false);
    const archivedAt = repo.find(thread.id)!.archivedAt;
    repo.setArchivedWithParent(thread.id, true);
    expect(repo.find(thread.id)).toMatchObject({ archivedAt, archivedWithParent: true });
    repo.setArchivedWithParent(thread.id, false);
    expect(repo.find(thread.id)).toMatchObject({ archivedAt, archivedWithParent: false });
  });

  it('rejects a missing thread for each archive write with thread_not_found', () => {
    expectThreadError(() => repo.markArchived(999, true), 'thread_not_found');
    expectThreadError(() => repo.markUnarchived(999), 'thread_not_found');
    expectThreadError(() => repo.setArchivedWithParent(999, true), 'thread_not_found');
  });

  it('filters list by archived with undefined (all), true (archived), and false (active)', () => {
    const active = repo.create({ title: 'Active', projectId: 1 });
    const archived = repo.create({ title: 'Archived', projectId: 1 });
    repo.markArchived(archived.id, false);
    const ids = (archivedFilter: boolean | undefined): number[] => repo.list({ archived: archivedFilter }).map((t) => t.id);

    expect(ids(undefined)).toEqual(expect.arrayContaining([active.id, archived.id]));
    expect(ids(undefined)).toHaveLength(2);
    expect(ids(true)).toEqual([archived.id]);
    expect(ids(false)).toEqual([active.id]);
  });
});

describe('SqliteThreadRepository.find and list', () => {
  it('returns null for a missing thread', () => {
    expect(repo.find(999)).toBeNull();
  });

  it('separates undefined (no condition) from null (IS NULL) for projectId and parentId', () => {
    const projectRoot = repo.create({ title: 'project root', projectId: 1 });
    const projectChild = repo.create({ title: 'project child', projectId: 1, parentId: projectRoot.id });
    const project2Root = repo.create({ title: 'project2 root', projectId: 2 });
    const crossRoot = repo.create({ title: 'cross root', projectId: null });
    const crossChild = repo.create({ title: 'cross child', projectId: 1, parentId: crossRoot.id });
    const ids = (filter: Parameters<SqliteThreadRepository['list']>[0]): number[] => repo.list(filter).map((t) => t.id);

    expect(ids({})).toEqual(expect.arrayContaining([projectRoot.id, projectChild.id, project2Root.id, crossRoot.id, crossChild.id]));
    expect(ids({})).toHaveLength(5);

    // projectId: null is only the cross-project threads (`project_id IS NULL`); undefined lists every project's.
    expect(ids({ projectId: null })).toEqual([crossRoot.id]);
    expect(ids({ projectId: undefined })).toHaveLength(5);
    expect(ids({ projectId: 1 })).toEqual(expect.arrayContaining([projectRoot.id, projectChild.id, crossChild.id]));
    expect(ids({ projectId: 1 })).toHaveLength(3);

    // parentId: null is only the roots (`parent_id IS NULL`); undefined lists children too.
    expect(ids({ parentId: null })).toEqual(expect.arrayContaining([projectRoot.id, project2Root.id, crossRoot.id]));
    expect(ids({ parentId: null })).toHaveLength(3);
    expect(ids({ parentId: undefined })).toHaveLength(5);
    expect(ids({ parentId: projectRoot.id })).toEqual([projectChild.id]);
    expect(ids({ parentId: crossRoot.id })).toEqual([crossChild.id]);

    expect(ids({ projectId: null, parentId: null })).toEqual([crossRoot.id]);
    expect(ids({ projectId: 1, parentId: null })).toEqual([projectRoot.id]);
  });

  it('orders by updated_at descending, then id descending', () => {
    const first = repo.create({ title: 'first', projectId: 1 });
    const second = repo.create({ title: 'second', projectId: 1 });
    const third = repo.create({ title: 'third', projectId: 1 });
    db.prepare("UPDATE tasks SET updated_at = '2026-01-01 00:00:00' WHERE id IN (?, ?)").run(first.id, second.id);
    db.prepare("UPDATE tasks SET updated_at = '2026-01-02 00:00:00' WHERE id = ?").run(third.id);
    expect(repo.list({ projectId: 1 }).map((t) => t.id)).toEqual([third.id, second.id, first.id]);
  });
});

describe('SqliteThreadRepository and the title of the main conversation', () => {
  const follow = (id: number): void => { db.prepare('UPDATE tasks SET title_from_main = 1 WHERE id = ?').run(id); };
  const name = (sessionId: number, title: string): void => { db.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, sessionId); };

  it('says a thread was made as one', () => {
    expect(repo.create({ title: 't', projectId: null }).origin).toBe('thread');
  });

  it('takes the title of the conversation set as the main one, and keeps its own once there is none', () => {
    const thread = repo.create({ title: 't', projectId: 1 });
    const session = addSession(thread.id, 'a');
    name(session, 'chat');
    follow(thread.id);

    repo.setMainSession(thread.id, session);
    expect(repo.find(thread.id)!.title).toBe('chat');
    repo.setMainSession(thread.id, null);
    expect(repo.find(thread.id)!.title).toBe('chat');
  });

  it('stops following on a rename', () => {
    const thread = repo.create({ title: 't', projectId: 1 });
    const session = addSession(thread.id, 'a');
    follow(thread.id);
    repo.rename(thread.id, 'mine');

    repo.setMainSession(thread.id, session);
    name(session, 'chat');
    expect(repo.find(thread.id)!.title).toBe('mine');
  });
});
