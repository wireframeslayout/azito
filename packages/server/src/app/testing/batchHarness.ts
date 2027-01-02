// The coordinator of the batches over the hub's own parts and a real git repository. The conversations are not run: what
// a step's partner would do is told to the runner by the test.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { vi } from 'vitest';
import type { WorkflowRunRequest } from '@azito/contract';
import { testHubGitSupport } from '../../modules/git/testHubGitSupport';
import { BatchMerge, DEFAULT_MERGE_TIMEOUT_MS } from '../../modules/workflows/batch/BatchMerge';
import type { MergePort, MergeResult, MergeSubject } from '../../modules/workflows/batch/MergePort';
import { SqliteRunItemRepository, type RunItem } from '../../modules/workflows/batch/SqliteRunItemRepository';
import type { RunRef } from '../../modules/runs/Run';
import { SessionStepRuntime } from '../../modules/workflows/steps/runtime/SessionStepRuntime';
import type { StepWorkspace } from '../../modules/workflows/steps/runtime/StepWorkspace';
import { decideStepRecovery } from '../../modules/workflows/steps/recovery/decideStepRecovery';
import { describeRun } from '../../modules/workflows/start/describeRun';
import { resolveBatch } from '../../modules/workflows/start/resolveBatch';
import type { WorkflowRunStarterDeps } from '../../modules/workflows/start/WorkflowRunStarter';
import { hashRunSnapshot } from '../../modules/workflows/snapshot/fingerprint';
import { until } from '../../modules/sessions/testing/sessionHarness';
import { attach, execution, fixture, harness, setUp, starter, tearDown, threads, WORKFLOW } from './workflowStartHarness';

const CHILD = `
name = "look"
label = "Look"

[input]
kind = "request"
label = "request"
required = true

[[steps]]
id = "look"
skill = "review-skill"
`;

const batchToml = (maxParallel: number, confirm: boolean): string => `
name = "batch"
label = "Batch"

[target]
many = true

[run]
max_parallel = ${maxParallel}

[[steps]]
id = "items"
kind = "threads"
workflow = "look"
confirm = ${confirm}
`;

/** What the merges answer, in turn; `merged` when nothing is queued. */
export class ScriptedMerge implements MergePort {
  readonly merged: number[] = [];
  readonly inspected: number[] = [];
  results: MergeResult[] = [];
  inspection: MergeResult | { type: 'not_merged' } = { type: 'merged', commit: 'seen' };
  during: () => Promise<void> = async () => undefined;
  midMerge = false;

  async blockingUntracked(): Promise<string[]> {
    return [];
  }

  async parentInOperation(): Promise<boolean> {
    return this.midMerge;
  }

  async merge(subject: MergeSubject): Promise<MergeResult> {
    this.merged.push(subject.threadId);
    await this.during();
    return this.results.shift() ?? { type: 'merged', commit: `commit-${subject.threadId}` };
  }

  async inspect(subject: MergeSubject): Promise<MergeResult | { type: 'not_merged' }> {
    this.inspected.push(subject.threadId);
    return this.inspection;
  }
}

export let merge: ScriptedMerge;
/** Rows whose partner does not stop when it is called off. */
export let stubborn: Set<number>;
/** What became of asking the partner of each row: settled once its worktree is there. */
let begun: Map<number, Promise<unknown>>;

export const TIMING = { retryMs: 150, stopAnswerMs: 3000 };

export const items = (): SqliteRunItemRepository => new SqliteRunItemRepository(harness.db);

/** A hub that carries batches out, over what is in the database. */
export function assemble(): void {
  attach({ merge, timing: TIMING });
}

/** The merge the hub is to be put together with, over the fixture's repository. */
export const gitMerge = (timeoutMs = DEFAULT_MERGE_TIMEOUT_MS): BatchMerge => new BatchMerge({
  db: harness.db,
  serverRepo: harness.serverRepo,
  transportFactory: harness.transportFactory,
  hooksArgs: testHubGitSupport(fixture.root).hooksPathArgs(),
  hubGitIdentity: { name: 'hub', email: 'hub@example.invalid' },
  timeoutMs,
  warn: () => undefined,
});

/** The same hub with git doing the merges. */
export function assembleWithGit(port: MergePort = gitMerge()): void {
  execution.close();
  attach({ merge: port, timing: TIMING });
}

export async function setUpBatch(maxParallel = 2, confirm = false): Promise<void> {
  merge = new ScriptedMerge();
  stubborn = new Set();
  begun = new Map();
  const prototype = SessionStepRuntime.prototype;
  // As the real partner does before it asks anything: the run's worktree is there.
  vi.spyOn(prototype, 'start').mockImplementation(async function start(this: unknown, step) {
    const { deps } = this as { deps: { workspace: Pick<StepWorkspace, 'ensureWorktree'> } };
    const made = deps.workspace.ensureWorktree({ taskId: step.taskId, runId: step.runId }, step.target);
    begun.set(step.stepRowId, made);
    await made;
  });
  vi.spyOn(prototype, 'resume').mockResolvedValue(undefined);
  vi.spyOn(prototype, 'release').mockResolvedValue(undefined);
  vi.spyOn(prototype, 'isBusy').mockReturnValue(false);
  vi.spyOn(prototype, 'treeChanges').mockResolvedValue(null);
  vi.spyOn(prototype, 'treeNow').mockResolvedValue(null);
  vi.spyOn(prototype, 'cancel').mockImplementation(async (rowId) => {
    if (stubborn.has(rowId)) throw new Error('it goes on');
  });
  vi.spyOn(prototype, 'decideRecovery').mockImplementation((found) => decideStepRecovery({
    ...found,
    facts: {
      sessionId: 1, commandId: 'c', hasText: false, recorded: true, toldQuestionId: null, reportQuestionId: null,
      answer: null, absence: null, busy: true,
    },
  }));
  await setUp();
  const dir = path.join(fixture.root, 'workflows');
  fs.writeFileSync(path.join(dir, 'look.toml'), CHILD);
  fs.writeFileSync(path.join(dir, 'batch.toml'), batchToml(maxParallel, confirm));
  fs.writeFileSync(path.join(dir, 'merge-fix.toml'), WORKFLOW.replace('name = "flow"', 'name = "merge-fix"\nstandalone = false'));
  execution.close();
  assemble();
}

export async function tearDownBatch(): Promise<void> {
  await tearDown();
}

export const sub = (parent: number, title: string): number => threads.create({ title, projectId: 1, parentId: parent }).id;
export const item = (threadId: number, after: number[] = []) => ({ threadId, request: `do ${threadId}`, after });

/**
 * A run of the batch as a start would write it. No start of the hub makes one yet, so it is put together from what the
 * preview reads.
 */
export async function startBatch(parent: number, asked: ReturnType<typeof item>[]): Promise<RunRef> {
  const { deps } = starter as unknown as { deps: WorkflowRunStarterDeps };
  const task = deps.tasks.findThreadTask(parent)!;
  const request: WorkflowRunRequest = {
    workflow: 'batch', defaultProfile: 'std', workspace: 'new', baseBranch: 'main', request: 'Carry them out', items: asked,
  };
  const described = await describeRun(task, request, deps, (serverName) => resolveBatch(threads.find(parent)!, asked, serverName, deps));
  const snapshot = described.snapshot!;
  const fingerprint = hashRunSnapshot(snapshot);
  const run = deps.runs.startSteps(parent, {
    serverName: 'local', baseBranch: 'main', worktree: null, defaultProfile: null,
    request: { id: randomUUID(), hash: 'h' },
    snapshot: { content: JSON.stringify(snapshot), fingerprint },
  });
  await execution.runner.kickoff(run);
  return run;
}

export interface ParentRow { id: number; state: string; reason: string | null; summary: string | null; pending: number }
export const parentRow = (run: RunRef): ParentRow => harness.db.prepare(
  'SELECT id, state, reason, summary, stop_pending AS pending FROM run_steps WHERE run_id = ? ORDER BY id DESC LIMIT 1',
).get(run.runId) as ParentRow;

export const itemsOf = (run: RunRef): RunItem[] => items().list(parentRow(run).id);
export const itemOf = (run: RunRef, threadId: number): RunItem => itemsOf(run).find((each) => each.threadId === threadId)!;
export const states = (run: RunRef): string[] => itemsOf(run).map((each) => each.state);

export const childRuns = (threadId: number): Array<{ id: number; status: string }> => harness.db.prepare(
  "SELECT id, status FROM runs WHERE task_id = ? AND engine = 'steps' ORDER BY id",
).all(threadId) as Array<{ id: number; status: string }>;

export const childRow = (threadId: number): { id: number } => harness.db.prepare(
  'SELECT s.id FROM run_steps s JOIN runs r ON r.id = s.run_id WHERE r.task_id = ? ORDER BY s.id DESC LIMIT 1',
).get(threadId) as { id: number };

/** What the batch holds of a thread: why a run that did not start was not asked for, or was refused. */
const batchOf = (threadId: number): string => JSON.stringify({
  items: harness.db.prepare('SELECT * FROM run_items WHERE thread_id = ? ORDER BY id').all(threadId),
  attempts: harness.db.prepare(`SELECT a.* FROM run_item_attempts a JOIN run_items i ON i.id = a.item_id
    WHERE i.thread_id = ? ORDER BY a.id`).all(threadId),
});

export async function started(threadId: number, count = 1): Promise<void> {
  await until(() => childRuns(threadId).length === count && childRuns(threadId).at(-1)!.status === 'running',
    () => `run ${count} of thread ${threadId}: ${JSON.stringify(childRuns(threadId))} ${batchOf(threadId)}`);
}

/** The partner of the sub-thread's step reports the end of its work. */
export async function finish(threadId: number, outcome: 'done' | 'failed' = 'done'): Promise<void> {
  const end = outcome === 'done'
    ? { outcome, summary: 'seen', reason: null, choice: null }
    : { outcome, summary: null, reason: 'broke' };
  // A partner works in its worktree, so it has nothing to report before that is there.
  const { id } = childRow(threadId);
  await until(() => begun.has(id), () => `the partner of row ${id} to be asked`);
  await begun.get(id);
  await execution.runner.onEnd(id, end);
}

export async function stateIs(run: RunRef, threadId: number, state: string): Promise<void> {
  await until(() => itemOf(run, threadId).state === state, () => `#${threadId} to be ${state}: ${JSON.stringify(itemsOf(run))}`);
}

export async function parentIs(run: RunRef, state: string): Promise<void> {
  await until(() => parentRow(run).state === state, () => `the batch to be ${state}: ${JSON.stringify([parentRow(run), itemsOf(run)])}`);
}
