import { describe, it, expect, beforeEach } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';

// consumePendingApproval() (Issue #328 ninth-round review finding 4): the
// approve-execution route used to clear pendingOperation via the generic
// update() (read-then-write, no guard), so a double-submitted approval could
// both pass the route's own status check and each independently dispatch an
// operation — the second reading pendingOperation/pendingOperationWindowId
// the first had already started acting on. These tests exercise the REAL
// SQL (not a mock) to prove the guarded UPDATE is what actually enforces
// "only the first caller wins", using better-sqlite3 against an in-memory DB
// migrated the same way production is (openDatabase runs the full chain).

describe('SqliteTaskRepository.consumePendingApproval (Issue #328 ninth-round review finding 4)', () => {
  let db: SqliteDatabase;
  let repo: SqliteTaskRepository;
  let taskId: number;

  beforeEach(() => {
    db = openDatabase(':memory:');
    repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
    db.prepare(
      "INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')",
    ).run();
    taskId = repo.create({
      projectId: 1,
      unitId: null,
      serverName: null,
      title: 'Test task',
      description: null,
      status: 'pending_approval',
      currentPhase: null,
      selfReviewCount: 0,
      priority: 0,
      tmuxWindow: null,
      selfReviewMaxAttempts: null,
      requirePlanApproval: true,
      source: 'github',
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
      reviewSubagent: null,
      implementSubagent: null,
    sleepAfterPush: null,
      inputTrust: 'untrusted',
      executionApprovedFingerprintHash: null,
      pendingOperation: 'execute',
      pendingOperationWindowId: null,
      pendingOperationPriorStatus: 'open',
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
      createdByKind: 'operator',
      createdById: null,
      createdViaGeneration: null,
    });
    // create() doesn't accept `status` (it's always inserted as the
    // schema's 'open' default) — set it directly to reach the
    // 'pending_approval' state these tests need.
    repo.updateStatus(repo.currentRun(taskId), 'pending_approval');
  });

  it('the first call consumes the pending approval and clears the bookkeeping fields', () => {
    const consumed = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), executionApprovedFingerprintHash: 'abc123' });

    expect(consumed).toBe(true);
    const task = repo.findById(taskId);
    expect(task?.executionApprovedFingerprintHash).toBe('abc123');
    expect(task?.pendingOperation).toBeNull();
    expect(task?.pendingOperationWindowId).toBeNull();
    expect(task?.pendingOperationPriorStatus).toBeNull();
    // consumePendingApproval only touches the fields it's asked to plus the
    // pending-approval bookkeeping — status is untouched here (the approve
    // path's per-operation dispatch sets it afterward via updateStatus()).
    expect(task?.status).toBe('pending_approval');
  });

  it('persists a decision answer id on its run and consumes a plan rejection only once', () => {
    const run = repo.currentRun(taskId);
    repo.updateRun(run, { decisionAnswerId: 'answer-1' });
    expect(db.prepare('SELECT decision_answer_id FROM runs WHERE id = ?').get(run.runId)).toEqual({ decision_answer_id: 'answer-1' });

    repo.updateStatus(run, 'phase_review');
    repo.updateRun(run, { planMarkdown: 'plan' });
    expect(repo.rejectPlan(run, 'plan', 'answer-2')).toBe(true);
    expect(repo.rejectPlan(run, 'plan', 'answer-2')).toBe(false);
    expect(db.prepare('SELECT status, decision_answer_id FROM runs WHERE id = ?').get(run.runId)).toEqual({ status: 'failed', decision_answer_id: 'answer-2' });
  });

  it('a SECOND call for the same task (double-submitted approval) is rejected — the compare-and-clear affects zero rows', () => {
    const first = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), executionApprovedFingerprintHash: 'abc123' });
    const second = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), executionApprovedFingerprintHash: 'should-not-apply' });

    expect(first).toBe(true);
    expect(second).toBe(false);
    // The second call's fingerprint must NOT have overwritten the first's —
    // this is the actual harm a non-atomic double-consume would cause.
    expect(repo.findById(taskId)?.executionApprovedFingerprintHash).toBe('abc123');
  });

  it('a double-submitted DENIAL is likewise rejected on the second call', () => {
    const first = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), status: 'failed' });
    const second = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), status: 'archived' });

    expect(first).toBe(true);
    expect(second).toBe(false);
    // The second (losing) call's status must not have overwritten the first's.
    expect(repo.findById(taskId)?.status).toBe('failed');
  });

  it('does nothing when the task is not pending_approval (already resolved, or never blocked)', () => {
    repo.updateStatus(repo.currentRun(taskId), 'open');

    const consumed = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), executionApprovedFingerprintHash: 'abc123' });

    expect(consumed).toBe(false);
    expect(repo.findById(taskId)?.executionApprovedFingerprintHash).toBeNull();
  });

  it('does nothing when pendingOperation is already NULL (nothing left to consume)', () => {
    repo.updateRun(repo.currentRun(taskId), { pendingOperation: null, pendingOperationWindowId: null, pendingOperationPriorStatus: null });

    const consumed = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), executionApprovedFingerprintHash: 'abc123' });

    expect(consumed).toBe(false);
  });
});

// recordExecutionGateBlock() (Issue #328 review round, fix 1 + fix 2): the
// compare-and-swap counterpart to consumePendingApproval() above. These tests
// exercise the REAL SQL (not a mock) for the SAME reason the suite above
// does — the guard being tested lives entirely in the WHERE clause.

describe('SqliteTaskRepository.recordExecutionGateBlock (Issue #328 review round)', () => {
  let db: SqliteDatabase;
  let repo: SqliteTaskRepository;
  let taskId: number;

  beforeEach(() => {
    db = openDatabase(':memory:');
    repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
    db.prepare(
      "INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')",
    ).run();
    taskId = repo.create({
      projectId: 1,
      unitId: null,
      serverName: null,
      title: 'Test task',
      description: null,
      status: 'review',
      currentPhase: null,
      selfReviewCount: 0,
      priority: 0,
      tmuxWindow: null,
      selfReviewMaxAttempts: null,
      requirePlanApproval: true,
      source: 'github',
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
      reviewSubagent: null,
      implementSubagent: null,
    sleepAfterPush: null,
      inputTrust: 'untrusted',
      executionApprovedFingerprintHash: null,
      pendingOperation: null,
      pendingOperationWindowId: null,
      createdByKind: 'operator',
      createdById: null,
      createdViaGeneration: null,
      pendingOperationPriorStatus: null,
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
    });
    // create() always inserts status = the schema default ('open') — set it
    // directly to reach the 'review' state these tests need as the "real
    // prior status" a block should record.
    repo.updateStatus(repo.currentRun(taskId), 'review');
  });

  it('records the block: status -> pending_approval, pendingOperation/priorStatus persisted', () => {
    const recorded = repo.recordExecutionGateBlock(repo.currentRun(taskId), {
      pendingOperation: 'execute',
      priorStatus: 'review',
      manifestHash: 'hash-a',
    });

    expect(recorded).toBe(true);
    const task = repo.findById(taskId);
    expect(task?.status).toBe('pending_approval');
    expect(task?.pendingOperation).toBe('execute');
    expect(task?.pendingOperationPriorStatus).toBe('review');
    expect(task?.pendingOperationWindowId).toBeNull();
  });

  it('folds pendingOperationWindowId into the SAME atomic write for a respawn block (Issue #328 review round fix 1)', () => {
    const recorded = repo.recordExecutionGateBlock(repo.currentRun(taskId), {
      pendingOperation: 'respawn',
      priorStatus: 'review',
      manifestHash: 'hash-a',
      pendingOperationWindowId: 42,
    });

    expect(recorded).toBe(true);
    expect(repo.findById(taskId)?.pendingOperationWindowId).toBe(42);
  });

  it('a SECOND block attempt (a concurrently-blocked entry point) is rejected while the first is still outstanding — the compare-and-swap affects zero rows', () => {
    const first = repo.recordExecutionGateBlock(repo.currentRun(taskId), { pendingOperation: 'execute', priorStatus: 'review', manifestHash: 'hash-a' });
    const second = repo.recordExecutionGateBlock(repo.currentRun(taskId), { pendingOperation: 'resume', priorStatus: 'pending_approval', manifestHash: 'hash-b' });

    expect(first).toBe(true);
    expect(second).toBe(false);
    // The SECOND (losing) call's operation/windowId must not have overwritten
    // the first's — this is the actual harm a non-atomic read-then-write
    // would cause (Issue #328 review round finding this method exists to fix
    // in TaskRestoreService/WindowRespawnService, which used to call the
    // generic `update()` here instead).
    const task = repo.findById(taskId);
    expect(task?.pendingOperation).toBe('execute');
    expect(task?.pendingOperationPriorStatus).toBe('review');
  });

  it('is rejected once a concurrent approval already matches the manifest hash the block was evaluated against (Issue #328 review round fix 2 — closes the approval-rewind race)', () => {
    // Simulates: request A evaluated the gate against `hash-a` and decided it
    // needed to block; meanwhile a human concurrently approved the SAME
    // manifest (hash-a), so execution_approved_fingerprint_hash is now
    // exactly the hash A's block would be stale against. A's late write must
    // not rewind the just-approved task back to pending_approval.
    repo.updateRun(repo.currentRun(taskId), { executionApprovedFingerprintHash: 'hash-a' });

    const recorded = repo.recordExecutionGateBlock(repo.currentRun(taskId), {
      pendingOperation: 'execute',
      priorStatus: 'review',
      manifestHash: 'hash-a',
    });

    expect(recorded).toBe(false);
    const task = repo.findById(taskId);
    expect(task?.status).toBe('review');
    expect(task?.pendingOperation).toBeNull();
  });

  it('still succeeds when the approved fingerprint differs from the manifest hash being blocked (a real, still-unapproved drift)', () => {
    repo.updateRun(repo.currentRun(taskId), { executionApprovedFingerprintHash: 'some-older-hash' });

    const recorded = repo.recordExecutionGateBlock(repo.currentRun(taskId), {
      pendingOperation: 'execute',
      priorStatus: 'review',
      manifestHash: 'hash-a',
    });

    expect(recorded).toBe(true);
    expect(repo.findById(taskId)?.status).toBe('pending_approval');
  });

  it("refuses to write (and returns false) when the caller's priorStatus snapshot is already 'pending_approval' — a self-referential value that would make an eventual approval restore the task right back to pending_approval (Issue #328 review round fix 2, defensive guard)", () => {
    const recorded = repo.recordExecutionGateBlock(repo.currentRun(taskId), {
      pendingOperation: 'execute',
      priorStatus: 'pending_approval',
      manifestHash: 'hash-a',
    });

    expect(recorded).toBe(false);
    // Nothing was written — status stays whatever it was before this call
    // (not forced into pending_approval by a rejected write).
    expect(repo.findById(taskId)?.status).toBe('review');
    expect(repo.findById(taskId)?.pendingOperation).toBeNull();
  });

  it("is rejected when the task's status has already moved on from the caller's stale priorStatus snapshot (e.g. archived concurrently) — the guarded UPDATE must compare current status, not just overwrite it (Issue #328 review round, status-CAS fix)", () => {
    // request A read the task while it was 'review' and is about to block it.
    // Before A's write lands, a concurrent request archives the task —
    // status is no longer what A observed.
    repo.updateStatus(repo.currentRun(taskId), 'archived');

    const recorded = repo.recordExecutionGateBlock(repo.currentRun(taskId), {
      pendingOperation: 'execute',
      priorStatus: 'review', // A's stale snapshot — no longer the real status
      manifestHash: 'hash-a',
    });

    expect(recorded).toBe(false);
    // Without the status = ? guard in the WHERE clause, this write would
    // succeed and overwrite 'archived' with 'pending_approval', resurrecting
    // an archived task — and a later approval would restore it to 'review'
    // (A's stale priorStatus), letting it execute again.
    const task = repo.findById(taskId);
    expect(task?.status).toBe('archived');
    expect(task?.pendingOperation).toBeNull();
    expect(task?.pendingOperationPriorStatus).toBeNull();
  });
});

// preApproveExecution() (task/328 follow-up — creation-time pre-approval):
// the compare-and-swap counterpart used by decideExecutionPreApproval(),
// guarded on status='open' AND pending_operation IS NULL AND
// input_trust='untrusted' — a task outside that narrow window (already
// gate-blocked, already progressed, or trusted) must not be writable through
// this shortcut.
describe('SqliteTaskRepository.preApproveExecution (task/328 follow-up)', () => {
  let db: SqliteDatabase;
  let repo: SqliteTaskRepository;

  beforeEach(() => {
    db = openDatabase(':memory:');
    repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
    db.prepare(
      "INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')",
    ).run();
  });

  function createTask(overrides: { inputTrust?: 'trusted' | 'untrusted'; pendingOperation?: 'execute' | null } = {}): number {
    return repo.create({
      projectId: 1,
      unitId: null,
      serverName: null,
      title: 'Test task',
      description: null,
      status: 'open',
      currentPhase: null,
      selfReviewCount: 0,
      priority: 0,
      tmuxWindow: null,
      selfReviewMaxAttempts: null,
      requirePlanApproval: true,
      source: 'github',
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
      reviewSubagent: null,
      implementSubagent: null,
    sleepAfterPush: null,
      inputTrust: overrides.inputTrust ?? 'untrusted',
      executionApprovedFingerprintHash: null,
      pendingOperation: overrides.pendingOperation ?? null,
      pendingOperationWindowId: null,
      pendingOperationPriorStatus: null,
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
      createdByKind: 'operator',
      createdById: null,
      createdViaGeneration: null,
    });
  }

  it('writes the fingerprint and leaves status/pendingOperation untouched for a fresh open untrusted task', () => {
    const taskId = createTask();

    const written = repo.preApproveExecution(repo.currentRun(taskId), 'hash-abc');

    expect(written).toBe(true);
    const task = repo.findById(taskId);
    expect(task?.executionApprovedFingerprintHash).toBe('hash-abc');
    expect(task?.status).toBe('open');
    expect(task?.pendingOperation).toBeNull();
  });

  it('refuses to write for a trusted task — nothing to pre-approve', () => {
    const taskId = createTask({ inputTrust: 'trusted' });

    const written = repo.preApproveExecution(repo.currentRun(taskId), 'hash-abc');

    expect(written).toBe(false);
    expect(repo.findById(taskId)?.executionApprovedFingerprintHash).toBeNull();
  });

  it('refuses to write once the task has already been gate-blocked (pendingOperation set) — the normal pending_approval panel owns it now', () => {
    const taskId = createTask({ pendingOperation: 'execute' });
    repo.updateStatus(repo.currentRun(taskId), 'pending_approval');

    const written = repo.preApproveExecution(repo.currentRun(taskId), 'hash-abc');

    expect(written).toBe(false);
    expect(repo.findById(taskId)?.executionApprovedFingerprintHash).toBeNull();
  });

  it('refuses a second call once the fingerprint has already been recorded once and the task has moved past open', () => {
    const taskId = createTask();
    expect(repo.preApproveExecution(repo.currentRun(taskId), 'hash-abc')).toBe(true);
    repo.updateStatus(repo.currentRun(taskId), 'running');

    const secondWrite = repo.preApproveExecution(repo.currentRun(taskId), 'hash-def');

    expect(secondWrite).toBe(false);
    // First write's value survives untouched.
    expect(repo.findById(taskId)?.executionApprovedFingerprintHash).toBe('hash-abc');
  });
});

// Token-revoking-status revocation (Issue #28 third-party review finding 1,
// design v3 §2, then corrected by a later third-party review round — see
// TOKEN_REVOKING_STATUSES' doc comment on SqliteTaskRepository.ts):
// updateStatus() was originally the ONLY status-writing method that revoked
// outstanding task_tokens on a terminal status. update() (used by, e.g.,
// archive routes and async-failure handlers) and consumePendingApproval()
// (used by deny decisions, which can land on 'failed'/'archived') could each
// write such a status while leaving tokens live. These tests exercise the
// real SqliteTaskTokenRepository (not a mock) to prove every status-writing
// path revokes in the same transaction as its status write — AND that
// 'review'/'failed' (both follow-up-resumable onto a still-live tmux window)
// are deliberately excluded, so a resumed pane never inherits a dead token.
describe('SqliteTaskRepository token-revoking-status revocation (Issue #28 review finding 1)', () => {
  let db: SqliteDatabase;
  let repo: SqliteTaskRepository;
  let tokenRepo: SqliteTaskTokenRepository;
  let taskId: number;

  beforeEach(() => {
    db = openDatabase(':memory:');
    tokenRepo = new SqliteTaskTokenRepository(db);
    repo = new SqliteTaskRepository(db, tokenRepo);
    db.prepare(
      "INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')",
    ).run();
    taskId = repo.create({
      projectId: 1,
      unitId: null,
      serverName: null,
      title: 'Test task',
      description: null,
      status: 'running',
      currentPhase: null,
      selfReviewCount: 0,
      priority: 0,
      tmuxWindow: null,
      selfReviewMaxAttempts: null,
      requirePlanApproval: true,
      source: 'github',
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
      reviewSubagent: null,
      implementSubagent: null,
    sleepAfterPush: null,
      inputTrust: 'untrusted',
      executionApprovedFingerprintHash: null,
      pendingOperation: 'execute',
      pendingOperationWindowId: null,
      pendingOperationPriorStatus: 'open',
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
      createdByKind: 'operator',
      createdById: null,
      createdViaGeneration: null,
    });
    repo.updateStatus(repo.currentRun(taskId), 'running');
  });

  it('updateStatus() to a token-revoking status revokes every active token (baseline)', () => {
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];
    expect(tokenRepo.verify(taskId, secret)).toBe(true);

    repo.updateStatus(repo.currentRun(taskId), 'done');

    expect(tokenRepo.verify(taskId, secret)).toBe(false);
  });

  it('update({ status: "archived" }) revokes every active token — the read-then-write path archive handlers use', () => {
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];
    expect(tokenRepo.verify(taskId, secret)).toBe(true);

    repo.updateRun(repo.currentRun(taskId), { status: 'archived' });

    expect(tokenRepo.verify(taskId, secret)).toBe(false);
    expect(repo.findById(taskId)?.status).toBe('archived');
  });

  it('update({ status: "done" }) revokes every active token', () => {
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];

    repo.updateRun(repo.currentRun(taskId), { status: 'done' });

    expect(tokenRepo.verify(taskId, secret)).toBe(false);
  });

  it('update() writing an unrelated field (no status change) leaves active tokens alone', () => {
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];

    repo.updateRun(repo.currentRun(taskId), { agentSessionId: 'session-abc' });

    expect(tokenRepo.verify(taskId, secret)).toBe(true);
  });

  it("updateStatus() to 'review' leaves active tokens alone — review is the success terminal a human resumes from via follow-up, onto the same (still-token-bearing) tmux window", () => {
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];

    repo.updateStatus(repo.currentRun(taskId), 'review');

    expect(tokenRepo.verify(taskId, secret)).toBe(true);
  });

  it("update({ status: 'failed' }) leaves active tokens alone — most failure paths keep tmuxWindow alive and the follow-up comment box is enabled for 'failed' exactly like it is for 'review'", () => {
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];

    repo.updateRun(repo.currentRun(taskId), { status: 'failed' });

    expect(tokenRepo.verify(taskId, secret)).toBe(true);
    expect(repo.findById(taskId)?.status).toBe('failed');
  });

  it("consumePendingApproval() landing on 'failed' via a deny decision leaves active tokens alone (same reasoning as the update() case above)", () => {
    repo.updateStatus(repo.currentRun(taskId), 'pending_approval');
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];
    expect(tokenRepo.verify(taskId, secret)).toBe(true);

    const consumed = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), status: 'failed' });

    expect(consumed).toBe(true);
    expect(tokenRepo.verify(taskId, secret)).toBe(true);
    expect(repo.findById(taskId)?.status).toBe('failed');
  });

  it("consumePendingApproval() landing on 'archived' via a deny decision (e.g. a restore denial) revokes every active token", () => {
    repo.updateStatus(repo.currentRun(taskId), 'pending_approval');
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];
    expect(tokenRepo.verify(taskId, secret)).toBe(true);

    const consumed = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), status: 'archived' });

    expect(consumed).toBe(true);
    expect(tokenRepo.verify(taskId, secret)).toBe(false);
    expect(repo.findById(taskId)?.status).toBe('archived');
  });

  it('consumePendingApproval() approving into a non-revoking status leaves active tokens alone', () => {
    repo.updateStatus(repo.currentRun(taskId), 'pending_approval');
    const { token } = tokenRepo.issue(taskId, 1);
    const secret = token.split('.')[3];

    const consumed = repo.consumePendingApproval(repo.currentRun(taskId), { approvalRound: repo.approvalRound(repo.currentRun(taskId)), status: 'running' });

    expect(consumed).toBe(true);
    expect(tokenRepo.verify(taskId, secret)).toBe(true);
  });
});

// Issue #28 third-party review fix: the original countChildren()-based cap
// counted a parent's ENTIRE lifetime child count, so a parent that crossed
// N=20 across several follow-up runs could never spawn another child again,
// in ANY future run. countChildrenInGeneration scopes the count to a single
// window generation instead.
describe('SqliteTaskRepository.countChildrenInGeneration (Issue #28 third-party review fix)', () => {
  let db: SqliteDatabase;
  let repo: SqliteTaskRepository;
  let parentId: number;

  function makeChildFields(overrides: Partial<Parameters<SqliteTaskRepository['create']>[0]> = {}) {
    return {
      projectId: 1,
      unitId: null,
      serverName: null,
      title: 'Child task',
      description: null,
      status: 'open' as const,
      currentPhase: null,
      selfReviewCount: 0,
      priority: 0,
      tmuxWindow: null,
      selfReviewMaxAttempts: null,
      requirePlanApproval: true,
      source: 'local' as const,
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
      reviewSubagent: null,
      implementSubagent: null,
    sleepAfterPush: null,
      inputTrust: 'untrusted' as const,
      executionApprovedFingerprintHash: null,
      pendingOperation: null,
      pendingOperationWindowId: null,
      pendingOperationPriorStatus: null,
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
      createdByKind: 'task' as const,
      createdById: parentId,
      createdViaGeneration: null,
      ...overrides,
    };
  }

  beforeEach(() => {
    db = openDatabase(':memory:');
    repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
    db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')").run();
    parentId = repo.create(makeChildFields({ title: 'Parent task', createdByKind: 'operator', createdById: null }));
  });

  it('counts only children created under the given generation', () => {
    repo.create(makeChildFields({ createdViaGeneration: 1 }));
    repo.create(makeChildFields({ createdViaGeneration: 1 }));
    repo.create(makeChildFields({ createdViaGeneration: 2 }));

    expect(repo.countChildrenInGeneration(parentId, 1)).toBe(2);
    expect(repo.countChildrenInGeneration(parentId, 2)).toBe(1);
    expect(repo.countChildrenInGeneration(parentId, 3)).toBe(0);
  });

  it('does not count operator-originated children (createdViaGeneration NULL) toward any generation', () => {
    repo.create(makeChildFields({ createdViaGeneration: null }));
    repo.create(makeChildFields({ createdViaGeneration: 1 }));

    expect(repo.countChildrenInGeneration(parentId, 1)).toBe(1);
    // countChildren() (lifetime, ungenerationed) still sees both.
    expect(repo.countChildren(parentId)).toBe(2);
  });

  it('does not count another parent\'s children even under the same generation number', () => {
    const otherParentId = repo.create(makeChildFields({ title: 'Other parent', createdByKind: 'operator', createdById: null }));
    repo.create(makeChildFields({ createdViaGeneration: 1 }));
    repo.create(makeChildFields({ createdById: otherParentId, createdViaGeneration: 1 }));

    expect(repo.countChildrenInGeneration(parentId, 1)).toBe(1);
    expect(repo.countChildrenInGeneration(otherParentId, 1)).toBe(1);
  });
});

// clearTmuxWindowIfMatches() (Issue #28 third-party review, Fix 3): backs
// ExecuteTaskUseCase's rollback of a just-created tmux window when
// downstream setup (worktree creation, containment checks) fails AFTER the
// per-task rotation lock has already released. A concurrent rotation for the
// same task can persist a NEWER `tmux_window` in that gap; this guarded
// UPDATE must only clear the row when it still holds the exact window name
// the caller's own (failed) generation created, never a newer one.
describe('SqliteTaskRepository.clearTmuxWindowIfMatches (Issue #28 third-party review, Fix 3)', () => {
  let db: SqliteDatabase;
  let repo: SqliteTaskRepository;
  let taskId: number;

  beforeEach(() => {
    db = openDatabase(':memory:');
    repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
    db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')").run();
    taskId = repo.create({
      projectId: 1,
      unitId: null,
      serverName: null,
      title: 'Test task',
      description: null,
      status: 'in_progress',
      currentPhase: null,
      selfReviewCount: 0,
      priority: 0,
      tmuxWindow: 'w1',
      selfReviewMaxAttempts: null,
      requirePlanApproval: true,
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
      reviewSubagent: null,
      implementSubagent: null,
    sleepAfterPush: null,
      inputTrust: 'trusted',
      executionApprovedFingerprintHash: null,
      pendingOperation: null,
      pendingOperationWindowId: null,
      pendingOperationPriorStatus: null,
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
      createdByKind: 'operator',
      createdById: null,
      createdViaGeneration: null,
    });
  });

  it('clears tmux_window and returns true when it still matches the expected window name', () => {
    expect(repo.clearTmuxWindowIfMatches(repo.currentRun(taskId), 'w1')).toBe(true);
    expect(repo.findById(taskId)!.tmuxWindow).toBeNull();
  });

  it('leaves tmux_window untouched and returns false when a newer generation has already replaced it', () => {
    // Simulates a concurrent execute()/followUp() for the same task having
    // already rotated to a new window between this caller's window creation
    // and its (failed) downstream setup.
    repo.updateRun(repo.currentRun(taskId), { tmuxWindow: 'w2' });

    expect(repo.clearTmuxWindowIfMatches(repo.currentRun(taskId), 'w1')).toBe(false);
    expect(repo.findById(taskId)!.tmuxWindow).toBe('w2');
  });

  it('returns false and does nothing for an unknown task id', () => {
    expect(repo.clearTmuxWindowIfMatches(repo.currentRun(999999), 'w1')).toBe(false);
  });
});

// updateStatusIfWindowMatches() (Issue #87 third-party review, Important
// finding 1): backs the same rollback in ExecuteTaskUseCase — the status
// write ('failed') that follows a post-window-creation failure (fetch
// distribution, worktree creation, worktree path containment) must be
// guarded the same way clearTmuxWindowIfMatches guards the window reference
// above, or a concurrent execution that already created a NEWER window
// generation and moved the task to 'in_progress' gets its status stomped
// back to 'failed' by the FIRST (stale) execution's rollback.
describe('SqliteTaskRepository.updateStatusIfWindowMatches (Issue #87 third-party review, Important finding 1)', () => {
  let db: SqliteDatabase;
  let repo: SqliteTaskRepository;
  let tokenRepo: SqliteTaskTokenRepository;
  let taskId: number;

  beforeEach(() => {
    db = openDatabase(':memory:');
    tokenRepo = new SqliteTaskTokenRepository(db);
    repo = new SqliteTaskRepository(db, tokenRepo);
    db.prepare("INSERT INTO projects (id, name, slug, default_branch) VALUES (1, 'P', 'p', 'main')").run();
    taskId = repo.create({
      projectId: 1,
      unitId: null,
      serverName: null,
      title: 'Test task',
      description: null,
      status: 'in_progress',
      currentPhase: null,
      selfReviewCount: 0,
      priority: 0,
      tmuxWindow: 'w1',
      selfReviewMaxAttempts: null,
      requirePlanApproval: true,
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
      reviewSubagent: null,
      implementSubagent: null,
    sleepAfterPush: null,
      inputTrust: 'trusted',
      executionApprovedFingerprintHash: null,
      pendingOperation: null,
      pendingOperationWindowId: null,
      pendingOperationPriorStatus: null,
      pendingFollowUpBody: null,
      pendingFollowUpPhases: null,
      createdByKind: 'operator',
      createdById: null,
      createdViaGeneration: null,
    });
  });

  it('writes status and returns true when tmux_window still matches the expected window name', () => {
    const token = tokenRepo.issue(taskId, 1);

    expect(repo.updateStatusIfWindowMatches(repo.currentRun(taskId), 'w1', 'failed', token.id)).toBe(true);
    expect(repo.findById(taskId)!.status).toBe('failed');
  });

  it('leaves status untouched and returns false when a newer generation has already replaced tmux_window (regression: a stale rollback must not clobber a live concurrent execution)', () => {
    // Simulates a concurrent execute()/followUp() for the same task having
    // already rotated to a new window AND advanced the task to in_progress,
    // between this caller's window creation and its (failed) downstream
    // setup — exactly the race the fix closes.
    const token = tokenRepo.issue(taskId, 1);
    repo.updateRun(repo.currentRun(taskId), { tmuxWindow: 'w2', status: 'in_progress' });

    expect(repo.updateStatusIfWindowMatches(repo.currentRun(taskId), 'w1', 'failed', token.id)).toBe(false);
    expect(repo.findById(taskId)!.status).toBe('in_progress');
    expect(repo.findById(taskId)!.tmuxWindow).toBe('w2');
  });

  it('returns false and does nothing for an unknown task id', () => {
    const token = tokenRepo.issue(taskId, 1);
    expect(repo.updateStatusIfWindowMatches(repo.currentRun(999999), 'w1', 'failed', token.id)).toBe(false);
  });

  it('writes status and returns true when tmux_window has been cleared to NULL by the same generation and no newer generation has been issued (regression: ordinary window destruction, not a newer generation, must not block recording failure)', () => {
    // Simulates the ordinary window-destruction path (e.g.
    // TaskWindowDestruction) clearing THIS SAME generation's tmux_window to
    // NULL while this call's own distribution/worktree-creation await is
    // still in flight and about to fail. No newer task_tokens generation
    // has been issued for this task, so NULL here is NOT evidence of a
    // takeover, and must not block the failed-status write the way a
    // different non-NULL window name does.
    const token = tokenRepo.issue(taskId, 1);
    // `repo.update()`'s object-spread merge uses `??`, which treats an
    // explicit `null` the same as "field omitted" and falls back to the
    // CURRENT value — it cannot actually null out tmux_window (pre-existing
    // behavior, unrelated to this fix). `clearTmuxWindowIfMatches` performs
    // a real SQL `SET tmux_window = NULL` and is what the ordinary
    // window-destruction path this test simulates actually calls.
    expect(repo.clearTmuxWindowIfMatches(repo.currentRun(taskId), 'w1')).toBe(true);
    expect(repo.findById(taskId)!.tmuxWindow).toBeNull();

    expect(repo.updateStatusIfWindowMatches(repo.currentRun(taskId), 'w1', 'failed', token.id)).toBe(true);
    expect(repo.findById(taskId)!.status).toBe('failed');
  });

  it('leaves status untouched and returns false when tmux_window is NULL but a NEWER generation has already been issued for this task (regression: a stale rollback must not clobber a newer generation whose own window was later destroyed too)', () => {
    // First pass matched `tmux_window = expected` only (stuck-in-progress
    // bug). Second pass matched bare `tmux_window IS NULL` unconditionally
    // (this over-match bug: a NEWER generation's window can also end up
    // destroyed and NULLed, and a stale rollback for the OLD generation must
    // not then win the race and overwrite the newer generation's status).
    const oldToken = tokenRepo.issue(taskId, 1);
    tokenRepo.issue(taskId, 2); // newer generation, issued for this same task
    // `repo.create()` ignores `data.status` (defaults to 'open' at the DB
    // level), so status is set explicitly here via `update()`.
    // `clearTmuxWindowIfMatches` (not `repo.update`) is used for
    // tmux_window — see the previous test's comment for why.
    repo.updateRun(repo.currentRun(taskId), { status: 'in_progress' });
    expect(repo.clearTmuxWindowIfMatches(repo.currentRun(taskId), 'w1')).toBe(true);
    expect(repo.findById(taskId)!.tmuxWindow).toBeNull();

    expect(repo.updateStatusIfWindowMatches(repo.currentRun(taskId), 'w1', 'failed', oldToken.id)).toBe(false);
    expect(repo.findById(taskId)!.status).toBe('in_progress');
  });

  // Issue #87 third-party review, seventh pass, Important finding 2: a
  // stale rollback's `extraFields` (worktreePath/worktreeBranch) must go
  // through the SAME generation guard as the status write — previously they
  // were applied via a separate unconditional `update()` call regardless of
  // whether the guard matched, so a stale rollback could erase a NEWER,
  // live generation's already-persisted worktree info.
  it('writes both status and extraFields (worktreePath/worktreeBranch) together when the generation guard matches', () => {
    const token = tokenRepo.issue(taskId, 1);
    expect(
      repo.updateStatusIfWindowMatches(repo.currentRun(taskId), 'w1', 'failed', token.id, {
        worktreePath: null,
        worktreeBranch: null,
      }),
    ).toBe(true);
    const task = repo.findById(taskId)!;
    expect(task.status).toBe('failed');
    expect(task.worktreePath).toBeNull();
    expect(task.worktreeBranch).toBeNull();
  });

  it('leaves BOTH status and extraFields (worktreePath/worktreeBranch) untouched when a newer generation has already persisted its own worktree (regression: a stale rollback must not erase a live concurrent execution\'s worktree info)', () => {
    const staleToken = tokenRepo.issue(taskId, 1);
    // Simulate a concurrent execute() for the same task that rotated to a
    // new window generation and already persisted ITS OWN worktree fields.
    repo.updateRun(repo.currentRun(taskId), {
      tmuxWindow: 'w2',
      status: 'in_progress',
      worktreePath: '/srv/worktrees/new-gen',
      worktreeBranch: 'task/new-gen',
    });

    expect(
      repo.updateStatusIfWindowMatches(repo.currentRun(taskId), 'w1', 'failed', staleToken.id, {
        worktreePath: null,
        worktreeBranch: null,
      }),
    ).toBe(false);

    const task = repo.findById(taskId)!;
    expect(task.status).toBe('in_progress');
    expect(task.worktreePath).toBe('/srv/worktrees/new-gen');
    expect(task.worktreeBranch).toBe('task/new-gen');
  });

  // Issue #87 third-party review, 15th round, Important finding 2 (fourth
  // pass): a newer generation can have already issued its own token BEFORE
  // it has actually created its own tmux window — the row still carries the
  // OLD generation's `tmux_window` value during that gap. The third pass's
  // guard only applied the "no newer generation" NOT EXISTS check to the
  // `tmux_window IS NULL` arm, so the `tmux_window = ?` arm alone would
  // still match here and let the stale (old) generation's rollback win.
  it('leaves status untouched and returns false when tmux_window still holds the OLD window name but a NEWER generation has already been issued (regression: a stale rollback must not win a mid-handoff race before the new window is created)', () => {
    const oldToken = tokenRepo.issue(taskId, 1);
    // Newer generation's token is issued, but its own window has not been
    // created yet — the row still shows the OLD generation's tmux_window.
    tokenRepo.issue(taskId, 2);
    repo.updateRun(repo.currentRun(taskId), { status: 'in_progress' });

    expect(repo.updateStatusIfWindowMatches(repo.currentRun(taskId), 'w1', 'failed', oldToken.id)).toBe(false);
    expect(repo.findById(taskId)!.status).toBe('in_progress');
    expect(repo.findById(taskId)!.tmuxWindow).toBe('w1');
  });

  it('writes status and returns true via the tmux_window = ? arm when no newer generation has been issued (regression guard: the ordinary same-generation case must keep working)', () => {
    const token = tokenRepo.issue(taskId, 1);

    expect(repo.updateStatusIfWindowMatches(repo.currentRun(taskId), 'w1', 'failed', token.id)).toBe(true);
    expect(repo.findById(taskId)!.status).toBe('failed');
  });
});
