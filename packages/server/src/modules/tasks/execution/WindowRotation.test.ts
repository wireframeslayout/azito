import { describe, it, expect, vi } from 'vitest';
import { createRotatedWindow, ensureSessionWithLock, rollbackWindowReference, runExclusiveForTask, ServerSnapshotMismatchError, type ServerIsolationLock } from './WindowRotation';
import { TaskPaneEnvironmentService } from './TaskPaneEnvironmentService';
import type { ITaskTokenRepository, IssuedTaskToken } from '../tokens/TaskToken';
import type { Task } from '../Task';
import type { ServerConfig } from '../../servers/Server';
import type { TmuxClient, TmuxSession } from '../../tmux/TmuxClient';
import type { IMuxClient } from '../../tmux/IMuxClient';
import { KeyedMutex } from '../../../shared/keyedMutex';

// Issue #29 review (7th pass), Important finding 1: createRotatedWindow now
// locks+refetches `server` via a ServerIsolationLock instead of trusting the
// caller's own `server` argument — these tests give it a fresh KeyedMutex
// plus a `serverRepo` stub that always resolves back to the SAME `server`
// object the test constructed, so its behavior is unchanged from before this
// fix (no test here exercises a mid-flight isolation transition; that's
// covered by servers/routes.isolationIntent.test.ts and sessions.test.ts).
function makeLock(server: ServerConfig): ServerIsolationLock {
  return {
    serverIsolationMutex: new KeyedMutex(),
    serverRepo: { findByName: () => server },
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 1,
    projectId: 7,
    unitId: null,
    serverName: null,
    title: 'Test task',
    description: null,
    status: 'open',
    runEngine: overrides.runEngine ?? 'legacy',
    runStarted: overrides.runStarted ?? !['open', 'pending_approval'].includes(overrides.status ?? 'open'),
    currentPhase: null,
    selfReviewCount: 0,
    priority: 0,
    tmuxWindow: null,
    selfReviewMaxAttempts: null,
    requirePlanApproval: false,
    source: 'local',
    sourceRef: null,
    worktreePath: null,
    worktreeBranch: null,
    baseBranch: null,
    targetBranch: null,
    skipPr: false,
    workingDirectory: null,
    branch: null,
    planMarkdown: null,
    pendingQuestions: null,
    changedFiles: null,
    summaryJson: null,
    prUrl: null,
    agentSessionId: null,
    inputTrust: 'trusted',
    executionApprovedFingerprintHash: null,
    pendingOperation: null,
    pendingOperationWindowId: null,
    pendingOperationPriorStatus: null,
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
  sleepAfterPush: null,
    createdByKind: 'operator',
    createdById: null,
    createdViaGeneration: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeServer(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    name: 'srv',
    type: 'local',
    host: null,
    agentPort: null,
    agentToken: null,
    agentVersion: null,
    sshHost: null,
    hostProfile: null, sshHostFingerprint: null,
    isolationIntent: false,
    isolationVerifiedAt: null,
    isolationReport: null, isolationCleanupReport: null, maxChats: 8,
    defaultMux: 'tmux' as const, muxRuntime: 'system',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

/**
 * Minimal in-memory stand-in for the real SqliteTaskTokenRepository, faithful
 * to the two invariants these tests rely on: `issueNextGeneration` revokes
 * every currently-active row for the task before inserting the new one (same
 * "at most one active generation" contract the real repo's transaction
 * guarantees — see ITaskTokenRepository.issueNextGeneration's doc comment),
 * and `revoke` only ever touches the single row it's given.
 */
class FakeTaskTokenRepo implements ITaskTokenRepository {
  private rows = new Map<number, { taskId: number; windowGeneration: number; revoked: boolean }>();
  private nextId = 1;

  issue(taskId: number, windowGeneration: number): IssuedTaskToken {
    const id = this.nextId++;
    this.rows.set(id, { taskId, windowGeneration, revoked: false });
    return { id, token: `azt.task.${taskId}.${'a'.repeat(64)}` };
  }

  verify(_taskId: number, _secret: string): boolean {
    return false;
  }

  revokeAllForTask(taskId: number, _reason: string): number {
    let n = 0;
    for (const row of this.rows.values()) {
      if (row.taskId === taskId && !row.revoked) {
        row.revoked = true;
        n++;
      }
    }
    return n;
  }

  revokeLegacyForTask(taskId: number, reason: string): number {
    return this.revokeAllForTask(taskId, reason);
  }

  revoke(tokenId: number, _reason: string): number {
    const row = this.rows.get(tokenId);
    if (!row || row.revoked) return 0;
    row.revoked = true;
    return 1;
  }

  issueNextGeneration(taskId: number, revokeReason: string): IssuedTaskToken {
    this.revokeAllForTask(taskId, revokeReason);
    const nextGeneration = [...this.rows.values()].filter((r) => r.taskId === taskId).length + 1;
    return this.issue(taskId, nextGeneration);
  }

  getActiveGeneration(taskId: number): number | null {
    for (const row of this.rows.values()) {
      if (row.taskId === taskId && !row.revoked) return row.windowGeneration;
    }
    return null;
  }

  isActive(tokenId: number): boolean {
    return this.rows.get(tokenId)?.revoked === false;
  }
}

/** Resolves/rejects `create()` only once `release()` is called — lets tests control interleaving. */
function makeGate<T>(): { promise: Promise<T>; release: (value: T) => void; fail: (err: Error) => void } {
  let release!: (value: T) => void;
  let fail!: (err: Error) => void;
  const promise = new Promise<T>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  return { promise, release, fail };
}

// Issue #29 review (10th pass), Critical finding 1: session bootstrap
// (existence check + createSession) must run INSIDE the same isolation lock
// every other window-(re)creation helper in this file uses, against a
// server row re-read only once the lock is held.
describe('ensureSessionWithLock', () => {
  type MockMux = Pick<IMuxClient, 'listWorkspaces' | 'prepareWorkspace'>;
  function makeTmux(overrides: { listWorkspaces?: MockMux['listWorkspaces'] } = {}): MockMux {
    return {
      listWorkspaces: overrides.listWorkspaces ?? vi.fn(async (_server: ServerConfig) => []),
      prepareWorkspace: vi.fn(async (_server: ServerConfig, _name: string, _extraEnv?: Record<string, string>) => undefined),
    } as unknown as MockMux;
  }

  // Issue #29 review (11th pass), Critical finding 1: `ensureSessionWithLock`
  // must build extraEnv via the mask-only `isolationMaskForServer`, never
  // `uiTokenEnvForServer` (which INJECTS the live operator UI token for a
  // non-isolated server) — this is a task session, and injecting the
  // operator token here regressed the exact leak Issue #28 closed.
  it('creates a non-isolated server session with NO extraEnv (never injects the operator UI token), and returns created: true', async () => {
    const server = makeServer();
    const tmux = makeTmux();
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => server } };

    const result = await ensureSessionWithLock(tmux, lock, server, 'azito');

    expect(result.created).toBe(true);
    expect(result.server).toBe(server);
    expect(tmux.prepareWorkspace).toHaveBeenCalledWith(server, 'azito', {});
  });

  it('creates an isolated server session with the shared ISOLATION_MASKED_ENV mask', async () => {
    const server = makeServer({ isolationIntent: true });
    const tmux = makeTmux();
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => server } };

    const result = await ensureSessionWithLock(tmux, lock, server, 'azito');

    expect(result.created).toBe(true);
    expect(tmux.prepareWorkspace).toHaveBeenCalledWith(server, 'azito', { AZITO_UI_TOKEN: '', AZITO_AGENT_TOKEN: '', AZITO_WEBHOOK_TOKEN: '' });
  });

  it('does not create a session when one of that name already exists, and returns created: false', async () => {
    const server = makeServer();
    const tmux = makeTmux({ listWorkspaces: vi.fn(async () => [{ name: 'azito', windowCount: 0, attached: true, created: 0, windows: [] }]) as unknown as MockMux['listWorkspaces'] });
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => server } };

    const result = await ensureSessionWithLock(tmux, lock, server, 'azito');

    expect(result.created).toBe(false);
    expect(tmux.prepareWorkspace).not.toHaveBeenCalled();
  });

  it('re-reads the server from serverRepo INSIDE the lock and uses that row for both listSessions and createSession, never the caller-supplied argument', async () => {
    const staleServer = makeServer({ agentVersion: 'stale' });
    const freshServer = makeServer({ agentVersion: 'fresh' });
    const tmux = makeTmux();
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => freshServer } };

    const result = await ensureSessionWithLock(tmux, lock, staleServer, 'azito');

    expect(result.server).toBe(freshServer);
    expect(tmux.listWorkspaces).toHaveBeenCalledWith(freshServer);
    expect(tmux.prepareWorkspace).toHaveBeenCalledWith(freshServer, 'azito', expect.anything());
    expect(tmux.listWorkspaces).not.toHaveBeenCalledWith(staleServer);
    expect(tmux.prepareWorkspace).not.toHaveBeenCalledWith(staleServer, expect.anything(), expect.anything());
  });

  it('throws (never falls back to the stale argument) when the server was deleted between resolution and lock acquisition', async () => {
    const server = makeServer();
    const tmux = makeTmux();
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => null } };

    await expect(ensureSessionWithLock(tmux, lock, server, 'azito')).rejects.toThrow(/was not found/);
    expect(tmux.prepareWorkspace).not.toHaveBeenCalled();
  });

  // Issue #29 review (12th pass), Critical finding 1: a PUT /api/servers/:name
  // committing between the caller's own approval/resource/containment checks
  // (which ran against `server`, the argument passed in) and this lock being
  // acquired must abort instead of silently adopting the newer row.
  it('throws ServerSnapshotMismatchError (default enforceSnapshot=true) when the refetched row disagrees with the caller-supplied server on a security field', async () => {
    const expected = makeServer({ isolationIntent: false });
    const fresh = makeServer({ isolationIntent: true });
    const tmux = makeTmux();
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => fresh } };

    await expect(ensureSessionWithLock(tmux, lock, expected, 'azito')).rejects.toBeInstanceOf(ServerSnapshotMismatchError);
    expect(tmux.prepareWorkspace).not.toHaveBeenCalled();
  });

  it('does NOT throw on a security-field mismatch when enforceSnapshot is explicitly false (projects/routes.ts bootstrap opt-out)', async () => {
    const expected = makeServer({ isolationIntent: false });
    const fresh = makeServer({ isolationIntent: true });
    const tmux = makeTmux();
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => fresh } };

    const result = await ensureSessionWithLock(tmux, lock, expected, 'azito', false);

    expect(result.created).toBe(true);
    expect(result.server).toBe(fresh);
  });

  it('does not throw when the refetched row differs only in non-security fields (e.g. agentVersion, isolationVerifiedAt)', async () => {
    const expected = makeServer({ agentVersion: 'stale', isolationVerifiedAt: null });
    const fresh = makeServer({ agentVersion: 'fresh', isolationVerifiedAt: '2026-01-02T00:00:00Z' });
    const tmux = makeTmux();
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => fresh } };

    const result = await ensureSessionWithLock(tmux, lock, expected, 'azito');

    expect(result.created).toBe(true);
    expect(result.server).toBe(fresh);
  });

  it('serializes against a concurrent createRotatedWindow call for the same server name via the shared mutex', async () => {
    const server = makeServer();
    const order: string[] = [];
    const gate = (() => {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => { release = resolve; });
      return { promise, release };
    })();
    const tmux = makeTmux({
      listWorkspaces: vi.fn(async () => {
        order.push('ensureSession-listWorkspaces');
        await gate.promise;
        return [];
      }),
    });
    const paneEnvService = {
      buildEnvForNewWindow: vi.fn(() => ({ env: {}, tokenId: 1 })),
      revokeGeneration: vi.fn(),
    } as unknown as TaskPaneEnvironmentService;
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => server } };

    const sessionPromise = ensureSessionWithLock(tmux, lock, server, 'azito');
    // Give ensureSessionWithLock a turn to acquire the lock and reach its
    // (gated) listSessions call before queuing the second lock acquisition.
    await Promise.resolve();
    await Promise.resolve();

    const rotatedPromise = createRotatedWindow(paneEnvService, lock, server, makeTask(), 'test_failed', async () => {
      order.push('createRotatedWindow-create');
      return { result: { stdout: '', stderr: '', code: 0 }, windowName: 'task-1' };
    });

    // createRotatedWindow must not have started its own span yet — it's
    // queued behind ensureSessionWithLock's still-gated listSessions call.
    await Promise.resolve();
    expect(order).toEqual(['ensureSession-listWorkspaces']);

    gate.release();
    await sessionPromise;
    await rotatedPromise;

    expect(order).toEqual(['ensureSession-listWorkspaces', 'createRotatedWindow-create']);
  });
});

describe('runExclusiveForTask', () => {
  it('serializes concurrent operations for the same taskId (second only starts once the first settles)', async () => {
    const order: string[] = [];
    const gateA = makeGate<void>();

    const a = runExclusiveForTask(1, async () => {
      order.push('a-start');
      await gateA.promise;
      order.push('a-end');
    });
    const b = runExclusiveForTask(1, async () => {
      order.push('b-start');
    });

    // b must not have started yet — it's queued behind a's still-pending gate.
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['a-start']);

    gateA.release();
    await a;
    await b;

    expect(order).toEqual(['a-start', 'a-end', 'b-start']);
  });

  it('runs operations for DIFFERENT taskIds concurrently (no cross-task serialization)', async () => {
    const order: string[] = [];
    const gate1 = makeGate<void>();

    const p1 = runExclusiveForTask(1, async () => {
      order.push('task1-start');
      await gate1.promise;
      order.push('task1-end');
    });
    const p2 = runExclusiveForTask(2, async () => {
      order.push('task2-start');
    });

    await p2;
    expect(order).toEqual(['task1-start', 'task2-start']);

    gate1.release();
    await p1;
    expect(order).toEqual(['task1-start', 'task2-start', 'task1-end']);
  });

  it('queues a later call even when an earlier one for the same task REJECTS', async () => {
    const order: string[] = [];

    const a = runExclusiveForTask(3, async () => {
      order.push('a');
      throw new Error('a failed');
    });
    const b = runExclusiveForTask(3, async () => {
      order.push('b');
    });

    await expect(a).rejects.toThrow('a failed');
    await expect(b).resolves.toBeUndefined();
    expect(order).toEqual(['a', 'b']);
  });
});

// Issue #29 review (12th pass), Critical finding 1: createRotatedWindow's own
// refetch-and-mismatch-check, mirroring the ensureSessionWithLock coverage
// above.
describe('createRotatedWindow: server snapshot mismatch (Issue #29 review, 12th pass, Critical finding 1)', () => {
  function makeServices() {
    const tokenRepo = new FakeTaskTokenRepo();
    const projectSecretRepo = { findByProjectWithValues: vi.fn(() => []) } as any;
    const paneEnvService = new TaskPaneEnvironmentService(tokenRepo, projectSecretRepo, 'ui-token', true);
    return { tokenRepo, paneEnvService };
  }

  it('throws ServerSnapshotMismatchError and never calls create() when the refetched row disagrees on a security field', async () => {
    const { paneEnvService } = makeServices();
    const expected = makeServer({ type: 'local', host: null });
    const fresh = makeServer({ type: 'agent', host: '100.64.0.1', agentPort: 4100, agentToken: 'tok' });
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => fresh } };
    const create = vi.fn(async () => ({ result: { stdout: '', stderr: '', code: 0 }, windowName: 'task-1' }));

    await expect(createRotatedWindow(paneEnvService, lock, expected, makeTask(), 'test_failed', create)).rejects.toBeInstanceOf(ServerSnapshotMismatchError);
    expect(create).not.toHaveBeenCalled();
  });

  it('does not throw, and proceeds to create(), when enforceSnapshot is explicitly false', async () => {
    const { paneEnvService } = makeServices();
    const expected = makeServer({ isolationIntent: false });
    const fresh = makeServer({ isolationIntent: true });
    const lock: ServerIsolationLock = { serverIsolationMutex: new KeyedMutex(), serverRepo: { findByName: () => fresh } };
    const create = vi.fn(async () => ({ result: { stdout: '', stderr: '', code: 0 }, windowName: 'task-1' }));

    const result = await createRotatedWindow(paneEnvService, lock, expected, makeTask(), 'test_failed', create, false);

    expect(result.server).toBe(fresh);
    expect(create).toHaveBeenCalledWith(fresh, expect.anything());
  });

  it('proceeds normally (default enforceSnapshot=true) when the refetched row matches on every security field', async () => {
    const { paneEnvService } = makeServices();
    const server = makeServer();
    const lock = makeLock(server);
    const create = vi.fn(async () => ({ result: { stdout: '', stderr: '', code: 0 }, windowName: 'task-1' }));

    const result = await createRotatedWindow(paneEnvService, lock, server, makeTask(), 'test_failed', create);

    expect(result.server).toBe(server);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

// Issue #28 third-party review, Important finding: WindowRotation's kill->
// issue->create->persist span must be serialized per task, AND a rollback
// must revoke only the specific generation it issued — never every active
// generation for the task. These tests exercise both fixes together against
// the same interleaving the review described: two concurrent rotations for
// one task, where the OLDER one's create() fails after the NEWER one has
// already issued (and would, pre-fix, have revoked the older generation out
// from under it — or, without the lock, been revoked BY the newer one's own
// issuance mid-flight).
describe('createRotatedWindow + rollbackWindowReference under runExclusiveForTask (Issue #28 third-party review, WindowRotation.ts finding)', () => {
  function makeServices() {
    const tokenRepo = new FakeTaskTokenRepo();
    const projectSecretRepo = { findByProjectWithValues: vi.fn(() => []) } as any;
    const paneEnvService = new TaskPaneEnvironmentService(tokenRepo, projectSecretRepo, 'ui-token', true);
    return { tokenRepo, paneEnvService };
  }

  it('a slow, later-failing rotation never revokes a DIFFERENT, already-persisted generation from a faster concurrent rotation for the same task, and the two never interleave', async () => {
    const { tokenRepo, paneEnvService } = makeServices();
    const server = makeServer();
    const task = makeTask({ id: 42 });
    const issuedTokenIds: number[] = [];
    const realBuild = paneEnvService.buildEnvForNewWindow.bind(paneEnvService);
    vi.spyOn(paneEnvService, 'buildEnvForNewWindow').mockImplementation((...args) => {
      const result = realBuild(...args);
      issuedTokenIds.push(result.tokenId);
      return result;
    });

    const gateSlow = makeGate<{ result: { stdout: string; stderr: string; code: number }; windowName: string }>();
    const order: string[] = [];

    // The "slow" rotation is queued first but its create() doesn't resolve
    // until the test releases the gate below — by construction (the lock),
    // the "fast" rotation cannot even START issuing its own generation until
    // the slow one's whole span (including its failure handling) is done.
    const slow = runExclusiveForTask(task.id, async () => {
      order.push('slow-start');
      const created = await createRotatedWindow(paneEnvService, makeLock(server), server, task, 'slow_failed', async () => gateSlow.promise);
      order.push('slow-end');
      return created;
    }).catch((err: unknown) => err as Error);

    const fast = runExclusiveForTask(task.id, async () => {
      order.push('fast-start');
      const created = await createRotatedWindow(paneEnvService, makeLock(server), server, task, 'fast_failed', async () => ({
        result: { stdout: '', stderr: '', code: 0 },
        windowName: 'fast-window',
      }));
      order.push('fast-end');
      return created;
    });

    // The fast rotation must not have started at all yet — it's queued
    // behind the slow one's still-open gate.
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['slow-start']);

    // Now let the slow one fail (agent-transport non-zero exit).
    gateSlow.release({ result: { stdout: '', stderr: 'boom', code: 1 }, windowName: 'slow-window' });

    const slowResult = await slow;
    const fastResult = await fast;

    expect(order).toEqual(['slow-start', 'fast-start', 'fast-end']);
    expect(slowResult).toBeInstanceOf(Error);
    expect((slowResult as Error).message).toMatch(/Failed to create tmux window/);
    expect(fastResult.windowName).toBe('fast-window');
    expect(issuedTokenIds).toHaveLength(2);
    const [slowTokenId, fastTokenId] = issuedTokenIds;

    // The slow rotation's own generation was revoked by its own failure
    // handling inside createRotatedWindow...
    expect(tokenRepo.isActive(slowTokenId)).toBe(false);
    // ...but the fast rotation's generation, already created and returned
    // successfully, must still be active — a blanket revokeAllForTask from
    // the slow rotation's rollback (the pre-fix behavior) would have wiped
    // this out too, and running the two spans concurrently instead of under
    // runExclusiveForTask could have let the fast rotation's own issuance
    // revoke the slow one mid-flight (the interleaving the lock exists to
    // prevent).
    expect(tokenRepo.isActive(fastTokenId)).toBe(true);
  });

  it('rollbackWindowReference revokes only the tokenId it was given, not a concurrently-issued newer generation', async () => {
    const { tokenRepo, paneEnvService } = makeServices();
    const server = makeServer();
    const task = makeTask({ id: 43 });

    // Simulate: rotation A already succeeded and persisted (generation 1)...
    const a = await createRotatedWindow(paneEnvService, makeLock(server), server, task, 'a_failed', async () => ({
      result: { stdout: '', stderr: '', code: 0 },
      windowName: 'a-window',
    }));
    // ...then a LATER rotation B is issued for the same task (generation 2,
    // which — per issueNextGeneration's contract — revokes generation 1 as
    // part of normal rotation, same as a real follow-up execute() would).
    const b = await createRotatedWindow(paneEnvService, makeLock(server), server, task, 'b_failed', async () => ({
      result: { stdout: '', stderr: '', code: 0 },
      windowName: 'b-window',
    }));
    expect(tokenRepo.isActive(a.tokenId)).toBe(false); // superseded by b's issuance, as expected
    expect(tokenRepo.isActive(b.tokenId)).toBe(true);

    // Now B's OWN follow-up step fails (e.g. worktree creation) and rolls
    // B's specific generation back — this must never touch A's row (already
    // revoked, and irrelevant to B's rollback) nor pretend to touch "the
    // task's tokens" in general.
    await rollbackWindowReference(
      Promise.resolve({ stdout: '', stderr: '', code: 0 }),
      paneEnvService,
      b.tokenId,
      'b_rollback',
      () => {},
      () => {},
    );

    expect(tokenRepo.isActive(b.tokenId)).toBe(false);
  });
});

// Issue #28 third-party review, second round: `onGone` throwing (e.g. a DB
// write failing) previously skipped the revoke that follows it — the
// just-killed window's generation was left valid forever with nothing in
// the DB pointing at it. `rollbackWindowReference` must always attempt the
// revoke, and must still propagate `onGone`'s error to the caller (not
// swallow it).
describe('rollbackWindowReference: onGone throwing must not skip the revoke', () => {
  function makeServices() {
    const tokenRepo = new FakeTaskTokenRepo();
    const projectSecretRepo = { findByProjectWithValues: vi.fn(() => []) } as any;
    const paneEnvService = new TaskPaneEnvironmentService(tokenRepo, projectSecretRepo, 'ui-token', true);
    return { tokenRepo, paneEnvService };
  }

  it('still revokes the generation, and propagates the error, when onGone throws', async () => {
    const { tokenRepo, paneEnvService } = makeServices();
    const server = makeServer();
    const task = makeTask({ id: 50 });

    const created = await createRotatedWindow(paneEnvService, makeLock(server), server, task, 'unused', async () => ({
      result: { stdout: '', stderr: '', code: 0 },
      windowName: 'w',
    }));
    expect(tokenRepo.isActive(created.tokenId)).toBe(true);

    const onGone = vi.fn(() => {
      throw new Error('reference bookkeeping failed');
    });
    const onStillAlive = vi.fn();

    await expect(
      rollbackWindowReference(
        Promise.resolve({ stdout: '', stderr: '', code: 0 }),
        paneEnvService,
        created.tokenId,
        'kill_confirmed',
        onGone,
        onStillAlive,
      ),
    ).rejects.toThrow('reference bookkeeping failed');

    expect(onGone).toHaveBeenCalledTimes(1);
    expect(onStillAlive).not.toHaveBeenCalled();
    // The critical assertion: despite onGone throwing, the revoke still ran.
    expect(tokenRepo.isActive(created.tokenId)).toBe(false);
  });

  // Issue #28 third-party review, D-track fix 4: a plain `try { onGone() }
  // finally { revoke() }` lets a revoke failure REPLACE onGone's error (a
  // `finally` block's own throw always wins) — the caller's real domain
  // failure (e.g. a DB write) was silently lost behind an unrelated revoke
  // error. Both must be attempted independently, and onGone's error must be
  // the one that propagates.
  it('propagates onGone\'s error (not the revoke\'s) when BOTH onGone and the revoke fail', async () => {
    const { tokenRepo, paneEnvService } = makeServices();
    const server = makeServer();
    const task = makeTask({ id: 51 });

    const created = await createRotatedWindow(paneEnvService, makeLock(server), server, task, 'unused', async () => ({
      result: { stdout: '', stderr: '', code: 0 },
      windowName: 'w',
    }));

    const onGone = vi.fn(() => {
      throw new Error('reference bookkeeping failed');
    });
    const onStillAlive = vi.fn();
    const revokeSpy = vi.spyOn(paneEnvService, 'revokeGeneration').mockImplementation(() => {
      throw new Error('revoke transport failed');
    });

    let thrown: unknown;
    try {
      await rollbackWindowReference(
        Promise.resolve({ stdout: '', stderr: '', code: 0 }),
        paneEnvService,
        created.tokenId,
        'kill_confirmed',
        onGone,
        onStillAlive,
      );
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('reference bookkeeping failed');
    expect(onGone).toHaveBeenCalledTimes(1);
    // The revoke was still attempted despite onGone having already failed.
    expect(revokeSpy).toHaveBeenCalledWith(created.tokenId, 'kill_confirmed');
    expect(onStillAlive).not.toHaveBeenCalled();
    // Issue #28 third-party review, follow-up (batch-2) fix: the doc comment
    // promises the revoke error is attached as onGone's error's `cause` when
    // both fail — verify it structurally, not just via a console.warn.
    expect((thrown as Error).cause).toBeInstanceOf(Error);
    expect(((thrown as Error).cause as Error).message).toBe('revoke transport failed');
  });

  // Follow-up fix (Issue #28 batch review): a prior version of this function
  // made a lone revoke failure log-only when `onGone` succeeded, so the
  // whole call reported success even though the just-killed window's token
  // generation was still live. A standalone revoke failure must now
  // propagate to the caller just like a standalone onGone failure does.
  it('propagates the revoke error when the revoke ALONE fails (onGone succeeds)', async () => {
    const { paneEnvService } = makeServices();
    const server = makeServer();
    const task = makeTask({ id: 52 });

    const created = await createRotatedWindow(paneEnvService, makeLock(server), server, task, 'unused', async () => ({
      result: { stdout: '', stderr: '', code: 0 },
      windowName: 'w',
    }));

    const onGone = vi.fn();
    const onStillAlive = vi.fn();
    const revokeSpy = vi.spyOn(paneEnvService, 'revokeGeneration').mockImplementation(() => {
      throw new Error('revoke transport failed');
    });

    await expect(
      rollbackWindowReference(
        Promise.resolve({ stdout: '', stderr: '', code: 0 }),
        paneEnvService,
        created.tokenId,
        'kill_confirmed',
        onGone,
        onStillAlive,
      ),
    ).rejects.toThrow('revoke transport failed');

    expect(onGone).toHaveBeenCalledTimes(1);
    expect(revokeSpy).toHaveBeenCalledWith(created.tokenId, 'kill_confirmed');
    expect(onStillAlive).not.toHaveBeenCalled();
  });
});
