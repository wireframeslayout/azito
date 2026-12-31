import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { KeyedMutex } from '../../shared/keyedMutex';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import type { Thread } from './Thread';
import { ThreadArchiveService, type ThreadConversationCloser, type ThreadRunCloser } from './ThreadArchiveService';
import { ThreadGate } from './ThreadGate';
import { NO_CONVERSATIONS } from '../tasks/testing/noConversations';

let db: SqliteDatabase;
let repo: SqliteThreadRepository;
let assertCloseable: ReturnType<typeof vi.fn<(threadId: number) => void>>;
let close: ReturnType<typeof vi.fn<(threadId: number, principal: Principal) => Promise<void>>>;
let reopen: ReturnType<typeof vi.fn<(threadId: number) => void>>;
let closer: ThreadRunCloser;
let service: ThreadArchiveService;
let gate: ThreadGate;

beforeEach(() => {
  db = openDatabase(':memory:');
  repo = new SqliteThreadRepository(db);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one'), (2, 'two', 'two')").run();
  assertCloseable = vi.fn((_threadId: number): void => {});
  close = vi.fn(async (_threadId: number, _principal: Principal): Promise<void> => {});
  reopen = vi.fn((_threadId: number): void => {});
  closer = { holdsBatch: () => false, assertCloseable, stopSteps: vi.fn(async () => []), close, reopen };
  gate = new ThreadGate(repo, new KeyedMutex());
  service = new ThreadArchiveService(repo, closer, NO_CONVERSATIONS, gate);
});

afterEach(() => db.close());

function parent(title = 'Parent'): Thread {
  return repo.create({ title, projectId: 1 });
}

function child(parentId: number, title = 'Child'): Thread {
  return repo.create({ title, projectId: 1, parentId });
}

describe('ThreadArchiveService.archive', () => {
  it('archives active children before the parent and leaves a pre-archived child alone', async () => {
    const root = parent();
    const early = child(root.id, 'Early');
    repo.markArchived(early.id, false);
    const active = child(root.id, 'Active');

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(repo.find(root.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });
    expect(repo.find(active.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: true });
    expect(repo.find(early.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });
    expect(assertCloseable.mock.calls.map(([id]) => id)).toEqual([root.id, active.id]);
    expect(close.mock.calls.map(([id]) => id)).toEqual([active.id, root.id]);
    expect(close.mock.calls.every(([, principal]) => principal === OPERATOR_PRINCIPAL)).toBe(true);
  });

  it('stops the workflow run of each thread before its conversations are closed', async () => {
    const root = parent();
    const active = child(root.id, 'Active');
    const calls: string[] = [];
    closer.stopSteps = async (id) => { calls.push(`stop ${id}`); return []; };
    const conversations: ThreadConversationCloser = { ...NO_CONVERSATIONS, close: async (id) => { calls.push(`close ${id}`); } };

    await new ThreadArchiveService(repo, closer, conversations, gate).archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    for (const id of [root.id, active.id]) {
      expect(calls.indexOf(`stop ${id}`)).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf(`stop ${id}`)).toBeLessThan(calls.indexOf(`close ${id}`));
    }
    // Asked again after each close, for what could not be stopped before it.
    expect(calls.filter((call) => call.startsWith('stop'))).toHaveLength(2 * calls.filter((call) => call.startsWith('close')).length);
  });

  it('rejects an unclosable child in the pre-check without changing anything', async () => {
    const root = parent();
    const first = child(root.id, 'First');
    const second = child(root.id, 'Second');
    assertCloseable.mockImplementation((id) => {
      if (id === second.id) throw new Error('window busy');
    });

    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toThrow('window busy');

    for (const thread of [root, first, second]) {
      expect(repo.find(thread.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
    }
    expect(close).not.toHaveBeenCalled();
  });

  it('picks up a child created while the parent is being archived', async () => {
    const root = parent();
    const first = child(root.id, 'First');
    let late: Thread | null = null;
    close.mockImplementation(async (id) => {
      if (id === first.id && late === null) late = child(root.id, 'Late');
    });

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(late).not.toBeNull();
    expect(repo.find(late!.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: true });
    expect(close.mock.calls.map(([id]) => id)).toEqual([first.id, late!.id, root.id]);
    expect(assertCloseable.mock.calls.map(([id]) => id)).toEqual([root.id, first.id, late!.id]);
  });

  it('leaves parent active on a partial failure and archives the rest on retry', async () => {
    const root = parent();
    const first = child(root.id, 'First');
    const second = child(root.id, 'Second');
    let calls = 0;
    close.mockImplementation(async () => {
      calls += 1;
      if (calls === 2) throw new Error('close failed');
    });

    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toThrow('close failed');
    expect(repo.find(root.id)?.archivedAt).toBeNull();
    const archived = [first, second].map((thread) => repo.find(thread.id)!);
    expect(archived.filter((thread) => thread.archivedAt !== null)).toHaveLength(1);
    expect(archived.filter((thread) => thread.archivedAt === null)).toHaveLength(1);

    close.mockImplementation(async () => {});
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(repo.find(root.id)?.archivedAt).not.toBeNull();
    for (const thread of [first, second]) {
      expect(repo.find(thread.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: true });
    }
  });

  it('clears a leftover flag when an active child is archived on its own', async () => {
    const root = parent();
    const first = child(root.id, 'First');
    const second = child(root.id, 'Second');
    let calls = 0;
    close.mockImplementation(async () => {
      calls += 1;
      if (calls === 2) throw new Error('close failed');
    });
    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toThrow('close failed');
    const stale = [first, second].map((thread) => repo.find(thread.id)!).find((thread) => thread.archivedAt === null)!;
    expect(stale.archivedWithParent).toBe(true);

    close.mockImplementation(async () => {});
    await service.archive(stale.id, OPERATOR_PRINCIPAL, { endConversations: false });
    expect(repo.find(stale.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    await service.unarchive(root.id);
    expect(repo.find(stale.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });
  });

  it('treats an active child with a leftover flag as archived with its parent when the parent is archived again', async () => {
    const root = parent();
    const only = child(root.id);
    close.mockImplementation(async () => { throw new Error('close failed'); });
    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toThrow('close failed');
    expect(repo.find(only.id)).toMatchObject({ archivedAt: null, archivedWithParent: true });

    close.mockImplementation(async () => {});
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    await service.unarchive(root.id);

    expect(repo.find(root.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
    expect(repo.find(only.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
  });

  it('is idempotent for an archived thread', async () => {
    const root = parent();
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    db.prepare("UPDATE tasks SET updated_at = '2000-01-01 00:00:00' WHERE id = ?").run(root.id);
    close.mockClear();
    assertCloseable.mockClear();

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(close).not.toHaveBeenCalled();
    expect(assertCloseable).not.toHaveBeenCalled();
    expect(repo.find(root.id)?.updatedAt).toBe('2000-01-01 00:00:00');
  });

  it('tidies up an active child created while the root was closing', async () => {
    const root = parent();
    let late: Thread | null = null;
    close.mockImplementation(async (id) => {
      if (id === root.id) late = child(root.id, 'Late');
    });

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(late).not.toBeNull();
    expect(repo.find(root.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });
    expect(repo.find(late!.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: true });
    expect(close.mock.calls.map(([id]) => id)).toEqual([root.id, late!.id]);
    expect(assertCloseable.mock.calls.map(([id]) => id)).toEqual([root.id, late!.id]);
  });

  it('tidies up an active child when an archived root is archived again', async () => {
    const root = parent();
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    // A child left active under an archived root (a row written before the check, or by a racing writer).
    const lateId = Number(db.prepare("INSERT INTO tasks (project_id, parent_id, title) VALUES (1, ?, 'Late')").run(root.id).lastInsertRowid);
    close.mockClear();
    assertCloseable.mockClear();

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(close.mock.calls.map(([id]) => id)).toEqual([lateId]);
    expect(repo.find(root.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });
    expect(repo.find(lateId)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: true });
  });

  it('skips a child deleted while it is being archived and finishes the root', async () => {
    const root = parent();
    const only = child(root.id);
    close.mockImplementation(async (id) => {
      if (id === only.id) db.prepare('DELETE FROM tasks WHERE id = ?').run(only.id);
    });

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(repo.find(root.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });
    expect(repo.find(only.id)).toBeNull();
  });

  it('finishes quietly when the root disappears while it is being archived', async () => {
    const root = parent();
    close.mockImplementation(async (id) => {
      if (id === root.id) db.prepare('DELETE FROM tasks WHERE id = ?').run(root.id);
    });

    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).resolves.toEqual([]);

    expect(repo.find(root.id)).toBeNull();
  });

  it('archives a project-less root with a child', async () => {
    const root = repo.create({ title: 'Cross', projectId: null });
    const only = repo.create({ title: 'Child', projectId: 2, parentId: root.id });

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    expect(repo.find(root.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });
    expect(repo.find(only.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: true });
  });
});

describe('ThreadArchiveService.unarchive', () => {
  it('unarchives children with the flag and the parent, not a child archived earlier', async () => {
    const root = parent();
    const early = child(root.id, 'Early');
    repo.markArchived(early.id, false);
    const active = child(root.id, 'Active');
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    reopen.mockClear();

    await service.unarchive(root.id);

    expect(repo.find(root.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
    expect(repo.find(active.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
    expect(repo.find(early.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: false });
    expect(reopen.mock.calls.map(([id]) => id)).toEqual([active.id, root.id]);
  });

  it('refuses to unarchive a child while its parent is archived', async () => {
    const root = parent();
    const only = child(root.id);
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    reopen.mockClear();

    await expect(service.unarchive(only.id)).rejects.toMatchObject({ code: 'parent_archived' });

    expect(repo.find(root.id)?.archivedAt).not.toBeNull();
    expect(repo.find(only.id)).toMatchObject({ archivedAt: expect.any(String), archivedWithParent: true });
    expect(reopen).not.toHaveBeenCalled();
  });

  it('resumes after a partial failure with flagged children first', async () => {
    const root = parent();
    const first = child(root.id, 'First');
    const second = child(root.id, 'Second');
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    reopen.mockClear();
    let calls = 0;
    reopen.mockImplementation(() => {
      calls += 1;
      if (calls === 2) throw new Error('reopen failed');
    });

    await expect(service.unarchive(root.id)).rejects.toThrow('reopen failed');
    const children = [first, second].map((thread) => repo.find(thread.id)!);
    const restored = children.filter((thread) => thread.archivedAt === null);
    const still = children.filter((thread) => thread.archivedAt !== null);
    expect(restored).toHaveLength(1);
    expect(still).toHaveLength(1);
    expect(still[0]).toMatchObject({ archivedWithParent: true });
    expect(repo.find(root.id)?.archivedAt).not.toBeNull();

    reopen.mockClear();
    reopen.mockImplementation(() => {});
    await service.unarchive(root.id);

    expect(repo.find(root.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
    for (const thread of [first, second]) {
      expect(repo.find(thread.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
    }
    expect(reopen.mock.calls.map(([id]) => id)).not.toContain(restored[0].id);
  });

  it('restores an orphaned archived child on its own after its parent was deleted', async () => {
    const root = parent();
    const only = child(root.id);
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    db.prepare('DELETE FROM tasks WHERE id = ?').run(root.id);
    const orphan = repo.find(only.id)!;
    expect(orphan).toMatchObject({ parentId: null, archivedWithParent: true, archivedAt: expect.any(String) });

    await service.unarchive(orphan.id);

    expect(repo.find(orphan.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
  });

  it('is idempotent for an active thread without touching updated_at', async () => {
    const root = parent();
    db.prepare("UPDATE tasks SET updated_at = '2000-01-01 00:00:00' WHERE id = ?").run(root.id);

    await service.unarchive(root.id);

    expect(repo.find(root.id)).toMatchObject({ updatedAt: '2000-01-01 00:00:00', archivedAt: null, archivedWithParent: false });
    expect(reopen).not.toHaveBeenCalled();
  });
});

describe('ThreadArchiveService.create', () => {
  it('creates a root thread without a parent', async () => {
    const thread = await service.create({ title: 'Root', projectId: null });

    expect(thread).toMatchObject({ title: 'Root', projectId: null, parentId: null });
    expect(repo.find(thread.id)).toEqual(thread);
  });

  it('creates a child under an active parent, and refuses one under an archived parent', async () => {
    const root = parent();
    const active = await service.create({ title: 'Child', projectId: 1, parentId: root.id });
    expect(active.parentId).toBe(root.id);

    repo.markArchived(root.id, false);
    await expect(service.create({ title: 'Late', projectId: 1, parentId: root.id })).rejects.toMatchObject({ code: 'parent_archived' });
    expect(repo.list({ parentId: root.id }).map((thread) => thread.id)).toEqual([active.id]);
  });

  it('holds the parent lock while an archive is in flight and refuses the child afterwards', async () => {
    const root = parent();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    close.mockImplementation(async (id) => {
      if (id === root.id) {
        entered();
        await gate;
      }
    });

    const archiving = service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    await started;
    let settled = false;
    const creating = service.create({ title: 'Late', projectId: 1, parentId: root.id });
    creating.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await archiving;

    await expect(creating).rejects.toMatchObject({ code: 'parent_archived' });
    expect(repo.list({ parentId: root.id })).toEqual([]);
  });
});

describe('ThreadArchiveService serialization', () => {
  it('does not run unarchive of a parent and its child while archive of the parent is in flight', async () => {
    const root = parent();
    const only = child(root.id);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    close.mockImplementation(async (id) => {
      if (id === root.id) {
        entered();
        await gate;
      }
    });

    const archiving = service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    await started;
    const unarchiving = service.unarchive(root.id);
    await Promise.resolve();
    await Promise.resolve();
    expect(reopen).not.toHaveBeenCalled();
    release();
    await Promise.all([archiving, unarchiving]);

    expect(repo.find(root.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
    expect(repo.find(only.id)).toMatchObject({ archivedAt: null, archivedWithParent: false });
  });
});

describe('ThreadArchiveService and conversations', () => {
  const withConversations = (conversations: Partial<ThreadConversationCloser>) =>
    new ThreadArchiveService(repo, closer, { ...NO_CONVERSATIONS, ...conversations }, gate);
  const conversation = (threadId: number) => db
    .prepare("INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number) VALUES (?, 1, 'local', 'claude', 'h' || ?, '/w', 'default', ?)")
    .run(threadId, threadId, threadId);

  it('asks before anything is changed, and not when told to end them', async () => {
    const root = parent();
    const sub = child(root.id);
    const assertIdle = vi.fn((_ids: number[]): void => { throw new Error('at work'); });
    const service = withConversations({ assertIdle });

    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toThrow('at work');
    expect(assertIdle).toHaveBeenCalledWith([root.id, sub.id]);
    expect(close).not.toHaveBeenCalled();

    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: true });
    expect(repo.find(root.id)!.archivedAt).not.toBeNull();
  });

  it('stops the conversations before the run, and leaves both when they cannot be', async () => {
    const root = parent();
    const service = withConversations({ close: async () => { throw new Error('no answer'); } });

    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toThrow('no answer');

    expect(close).not.toHaveBeenCalled();
    expect(repo.find(root.id)!.archivedAt).toBeNull();
  });

  it('says that the thread is archived when a conversation is left after its run was closed, and finishes the next time', async () => {
    const root = parent();
    close.mockImplementation(async (id) => { repo.markArchived(id, false); });
    let fails = false;
    const closed: number[] = [];
    const service = withConversations({
      close: async (id) => {
        closed.push(id);
        if (fails) throw new Error('no answer');
        fails = close.mock.calls.length === 0;
      },
    });

    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false }))
      .rejects.toMatchObject({ code: 'conversations_left', message: expect.stringContaining('Archive it again') });

    fails = false;
    closed.length = 0;
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    expect(closed).toContain(root.id);
  });

  it('does not say that an active thread is archived when a subthread\'s conversation is left', async () => {
    const root = parent();
    const sub = child(root.id);
    close.mockImplementation(async (id) => { repo.markArchived(id, id === sub.id); });
    const service = withConversations({ close: async (id) => { if (id === sub.id && close.mock.calls.length > 0) throw new Error('no answer'); } });

    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.toThrow('no answer');
    await expect(service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false })).rejects.not.toMatchObject({ code: 'conversations_left' });

    expect(repo.find(root.id)!.archivedAt).toBeNull();
  });

  it('is the operator\'s alone where there are conversations', async () => {
    const root = parent();
    const task: Principal = { class: 'task', id: 99 };
    conversation(root.id);

    await expect(service.archive(root.id, task, { endConversations: true })).rejects.toMatchObject({ code: 'conversations_require_operator' });
    db.prepare("UPDATE sessions SET archived_at = datetime('now')").run();
    await service.archive(root.id, task, { endConversations: false });
    expect(repo.find(root.id)!.archivedAt).not.toBeNull();
  });

  it('stops a conversation added after the last look, before it marks the thread', async () => {
    const root = parent();
    const sub = child(root.id);
    const open = () => db.prepare('SELECT COUNT(*) FROM sessions WHERE archived_at IS NULL').pluck().get();
    const looks = new Map<number, number>();
    const service = withConversations({
      close: async (id) => {
        looks.set(id, (looks.get(id) ?? 0) + 1);
        // Right after the last look found nothing.
        if (looks.get(id) === 2) conversation(id);
        else db.prepare("UPDATE sessions SET archived_at = datetime('now') WHERE task_id = ?").run(id);
      },
    });

    for (const id of [sub.id, root.id]) {
      await service.archive(id, OPERATOR_PRINCIPAL, { endConversations: false });
      expect(repo.find(id)!.archivedAt).not.toBeNull();
      expect(open()).toBe(0);
    }
  });
});

describe('ThreadArchiveService.underParent', () => {
  it('runs the work in one transaction, and not at all under an archived parent', async () => {
    const root = parent();
    await expect(service.underParent(root.id, () => db.inTransaction)).resolves.toBe(true);
    await expect(service.underParent(root.id, () => { child(root.id); throw new Error('after the write'); })).rejects.toThrow('after the write');
    expect(repo.list({ parentId: root.id })).toEqual([]);
    repo.markArchived(root.id, false);
    const work = vi.fn();
    await expect(service.underParent(root.id, work)).rejects.toMatchObject({ code: 'parent_archived' });
    expect(work).not.toHaveBeenCalled();
  });
});
