import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPERATOR_PRINCIPAL, type Principal } from '../../shared/auth/Principal';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { KeyedMutex } from '../../shared/keyedMutex';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import type { Thread } from './Thread';
import type { ThreadRunCloser } from './ThreadArchiveService';
import { ThreadGate } from './ThreadGate';
import { ThreadArchiveService } from './ThreadArchiveService';
import { NO_CONVERSATIONS } from '../tasks/testing/noConversations';

let db: SqliteDatabase;
let repo: SqliteThreadRepository;
let close: ReturnType<typeof vi.fn<(threadId: number, principal: Principal) => Promise<void>>>;
let gate: ThreadGate;
let service: ThreadArchiveService;

beforeEach(() => {
  db = openDatabase(':memory:');
  repo = new SqliteThreadRepository(db);
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one')").run();
  close = vi.fn(async () => {});
  const closer: ThreadRunCloser = { holdsBatch: () => false, assertCloseable: vi.fn(), stopSteps: vi.fn(async () => []), close, reopen: vi.fn() };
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

describe('ThreadGate.withActive (moved from ThreadArchiveService.whileActive)', () => {
  it('runs work for an active child while holding the parent lock, so an archive waits for it', async () => {
    const root = parent();
    const only = child(root.id);
    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const working = gate.withActive(only.id, async () => {
      entered();
      await hold;
      return 'done';
    });
    await started;

    const archiving = service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(close).not.toHaveBeenCalled();
    release();
    await expect(working).resolves.toBe('done');
    await archiving;

    expect(repo.find(root.id)?.archivedAt).not.toBeNull();
    expect(repo.find(only.id)?.archivedAt).not.toBeNull();
  });

  it('refuses work for a child whose parent is archived, and does not run it', async () => {
    const root = parent();
    const only = child(root.id);
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    const work = vi.fn(() => 'done');

    await expect(gate.withActive(only.id, work)).rejects.toMatchObject({ code: 'parent_archived' });
    expect(work).not.toHaveBeenCalled();
  });

  it('runs work for a missing thread and for a root thread', async () => {
    const root = parent();
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    expect(await gate.withActive(9999, () => 'missing')).toBe('missing');
    expect(await gate.withActive(root.id, () => 'root')).toBe('root');
  });
});

describe('ThreadGate', () => {
  it('refuses work when the thread became archived while the call waited', async () => {
    const root = parent();
    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const holding = gate.withActive(root.id, async () => {
      entered();
      await hold;
    });
    await started;

    const archiving = service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    await Promise.resolve();
    const work = vi.fn(() => 'started');
    const waiting = gate.withActive(root.id, work);
    await Promise.resolve();
    await Promise.resolve();
    expect(work).not.toHaveBeenCalled();

    release();
    await holding;
    await archiving;
    await expect(waiting).rejects.toMatchObject({ code: 'thread_archived' });
    expect(work).not.toHaveBeenCalled();
    expect(repo.find(root.id)?.archivedAt).not.toBeNull();
  });

  it('runs work for a thread that was already archived before the call (restore)', async () => {
    const root = parent();
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });

    expect(await gate.withActive(root.id, () => 'restore')).toBe('restore');
  });

  it('refuses a child when its parent became archived while the call waited', async () => {
    const root = parent();
    const only = child(root.id);
    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const holding = gate.withActive(only.id, async () => {
      entered();
      await hold;
    });
    await started;

    const archiving = service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    await Promise.resolve();
    const work = vi.fn(() => 'started');
    const waiting = gate.withActive(only.id, work);
    await Promise.resolve();
    expect(work).not.toHaveBeenCalled();

    release();
    await holding;
    await archiving;
    await expect(waiting).rejects.toMatchObject({ code: 'parent_archived' });
    expect(work).not.toHaveBeenCalled();
    expect(repo.find(root.id)?.archivedAt).not.toBeNull();
    expect(repo.find(only.id)?.archivedAt).not.toBeNull();
  });

  it('serializes thread operations with withThreadLock and refuses a missing thread', async () => {
    const root = parent();
    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const order: string[] = [];
    const first = gate.withThreadLock(root.id, async () => {
      order.push('first-start');
      entered();
      await hold;
      order.push('first-end');
    });
    await started;
    const second = gate.withThreadLock(root.id, () => { order.push('second'); });
    await Promise.resolve();
    expect(order).toEqual(['first-start']);
    release();
    await first;
    await second;
    expect(order).toEqual(['first-start', 'first-end', 'second']);
    await expect(gate.withThreadLock(9999, () => 'never')).rejects.toMatchObject({ code: 'thread_not_found' });
  });

  it('tells whether a thread has active children', async () => {
    const root = parent();
    const only = child(root.id);
    expect(gate.hasActiveChildren(root.id)).toBe(true);
    expect(gate.hasActiveChildren(only.id)).toBe(false);
    await service.archive(root.id, OPERATOR_PRINCIPAL, { endConversations: false });
    expect(gate.hasActiveChildren(root.id)).toBe(false);
  });

  it('takes the new lock key when the parent disappears while withThreadLock waits', async () => {
    const root = parent();
    const only = child(root.id);
    const order: string[] = [];
    let releaseRoot!: () => void;
    let rootEntered!: () => void;
    const rootStarted = new Promise<void>((resolve) => { rootEntered = resolve; });
    const holdingRoot = gate.withThreadLock(root.id, async () => {
      rootEntered();
      await new Promise<void>((resolve) => { releaseRoot = resolve; });
    });
    await rootStarted;

    const waiting = gate.withThreadLock(only.id, () => { order.push('waiting'); });
    await Promise.resolve();
    db.prepare('DELETE FROM tasks WHERE id = ?').run(root.id);
    expect(repo.find(only.id)?.parentId).toBeNull();

    let releaseChild!: () => void;
    let childEntered!: () => void;
    const childStarted = new Promise<void>((resolve) => { childEntered = resolve; });
    const holdingChild = gate.withThreadLock(only.id, async () => {
      order.push('child-start');
      childEntered();
      await new Promise<void>((resolve) => { releaseChild = resolve; });
      order.push('child-end');
    });
    await childStarted;

    releaseRoot();
    await holdingRoot;
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(order).toEqual(['child-start']);

    releaseChild();
    await holdingChild;
    await waiting;
    expect(order).toEqual(['child-start', 'child-end', 'waiting']);
  });
});
