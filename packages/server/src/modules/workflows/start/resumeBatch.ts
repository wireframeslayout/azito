import { isItemStopped } from '../batch/childStops';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { acceptedFiles } from '../steps/stepFiles';
import { mapWithConcurrency } from '../../../shared/utils/mapWithConcurrency';
import { combinedOutput, runGit } from '../../git/runGit';
import type { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import type { IServerRepository, ServerConfig } from '../../servers/Server';
import type { ITaskRepository } from '../../tasks/Task';
import type { SqliteThreadRepository } from '../../threads/SqliteThreadRepository';
import { carryOver, choicesOf, type PreviousChoice, type PreviousWork, type ResumeChange, type ResumeRefusal, type ResumeVerdict } from '../batch/carryOver';
import { itemFingerprint } from '../batch/childSnapshot';
import type { ParentItem, RunItemState, SqliteRunItemRepository } from '../batch/SqliteRunItemRepository';
import type { SnapshotBatchItem, SnapshotItemResume, WorkflowRunSnapshot, RunTarget } from '../snapshot/RunSnapshotContent';
import type { StepRunner } from '../steps/StepRunner';
import type { SqliteStepsRunStore } from '../steps/SqliteStepsRunStore';
import { checkWorkspace, type WorkspaceDeps, type WorkspaceRequest } from './checkWorkspace';
import { problem, type StartProblem } from './problems';

/** How many sub-threads are read from git at once. */
const READ_AT_ONCE = 4;

export interface ResumeBatchDeps extends WorkspaceDeps {
  db: SqliteDatabase;
  items: Pick<SqliteRunItemRepository, 'ofParent' | 'origin' | 'latestAttempt' | 'hasStopPending' | 'attempts'>;
  runs: Pick<SqliteRunRepository, 'latest' | 'lastWorktree' | 'lastWorktreeBase' | 'findByStartRequest'>;
  runner: Pick<StepRunner, 'unstopped'>;
  store: Pick<SqliteStepsRunStore, 'snapshot' | 'isActive'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  tasks: Pick<ITaskRepository, 'findThreadTask'>;
  serverRepo: IServerRepository;
}

/** What is shown of a listed sub-thread's work from before. */
export interface ItemResumeView {
  verdict: ResumeVerdict;
  changed: ResumeChange[];
  /** What `previous` may say of it. */
  choices: PreviousChoice[];
  /** The worktree it has, with what taking it in would bring into the parent's branch. */
  worktree: { branch: string; baseBranch: string | null; commits: number; otherBase: boolean } | null;
  /** Commits made on the parent's branch after the item was taken in, merges left out: what may have undone it. */
  laterCommits: number | null;
}

/** A sub-thread of the batch before. */
export interface PreviousItemView {
  threadId: number;
  title: string;
  state: RunItemState;
  /** What it was asked to do; null when what that run was started with cannot be read. */
  request: string | null;
  after: number[];
}

export interface ResumedBatch {
  /** The snapshot with what is made of each item written into it; null as it came. */
  snapshot: WorkflowRunSnapshot | null;
  problems: StartProblem[];
  views: ReadonlyMap<number, ItemResumeView>;
  previous: PreviousItemView[];
}

export interface ResumeInput {
  parentId: number;
  asked: ReadonlyArray<{ threadId: number; previous?: PreviousChoice }>;
  target: RunTarget;
  snapshot: WorkflowRunSnapshot | null;
  /** The server and the folder can be worked in: nothing is read of them otherwise. */
  usable: boolean;
}

const REFUSALS: Readonly<Record<ResumeRefusal, string>> = {
  item_choice_required: 'has had a run since the batch took it in: choose to take it over or to do it again',
  item_previous_worktree: 'has a worktree of an earlier run: choose to go on in it, or leave the sub-thread out',
  item_choice_invalid: 'cannot be given that choice',
};

/** Why a batch of before cannot be taken as over: nothing is started beside what may still write. */
function unsettled(all: readonly ParentItem[], deps: ResumeBatchDeps): StartProblem[] {
  const why = new Map<number, string>();
  for (const item of all) {
    // A mark can outlast what it was about: it is looked at again, and holds only where that cannot tell of a stop.
    const marked = item.endedAt !== null && deps.items.hasStopPending(item.id) && !isItemStopped(item, deps);
    const left = item.endedAt === null ? item.reason ?? item.state : marked ? 'a run of it is not known to have stopped' : null;
    if (left !== null) why.set(item.threadId, left);
  }
  for (const threadId of new Set(all.map((item) => item.threadId))) {
    const left = deps.runner.unstopped(threadId);
    if (left.length > 0) why.set(threadId, left.join(', '));
  }
  return [...why].map(([threadId, reason]) => ({
    ...problem('previous_batch_unsettled', `The batch before is not over with thread ${threadId}: ${reason}`, reason), threadId,
  }));
}

/** The server the run works on, the parent's worktree of before and the commit it is at. */
interface Place {
  server: ServerConfig;
  workingDir: string;
  allowedRoot: string;
  parent: { path: string; head: string } | null;
  /** What a new work branch of a sub-thread starts from, as far as it is known now. */
  from: string;
}

async function git(deps: ResumeBatchDeps, server: ServerConfig, cwd: string, args: string[]): Promise<string> {
  const result = await runGit(deps.transportFactory.getTransport(server), cwd, args);
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${combinedOutput(result)}`);
  return result.stdout.trim();
}

async function isAncestor(deps: ResumeBatchDeps, server: ServerConfig, cwd: string, commit: string, of: string): Promise<boolean> {
  const result = await runGit(deps.transportFactory.getTransport(server), cwd, ['merge-base', '--is-ancestor', commit, of]);
  if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(`git merge-base failed: ${combinedOutput(result)}`);
  return result.exitCode === 0;
}

async function placeOf({ target, usable }: ResumeInput, deps: ResumeBatchDeps): Promise<Place | null> {
  const server = target.server.name === null ? null : deps.serverRepo.findByName(target.server.name);
  const allowedRoot = target.server.workingDirectory;
  const base = target.branches.base;
  if (!usable || !server || allowedRoot === null || base === null) return null;
  const parent = target.continues
    ? { path: target.continues.path, head: await git(deps, server, target.continues.path, ['rev-parse', '--verify', 'HEAD']) }
    : null;
  return { server, allowedRoot, workingDir: target.task.workingDirectory || allowedRoot, parent, from: parent?.head ?? base };
}

interface Read {
  resume: SnapshotItemResume | undefined;
  view: ItemResumeView;
  problems: StartProblem[];
}

/** How much of what is uncommitted there is not accepted as it lies. */
function unaccounted(
  { uncommittedFiles, untracked }: { uncommittedFiles: number; untracked: string[] }, db: SqliteDatabase, runId: number,
): number {
  const accepted = acceptedFiles(db, runId);
  return uncommittedFiles - untracked.filter((path) => accepted.has(path)).length;
}

/** Reads one sub-thread and decides what is made of it. */
async function readItem(
  item: SnapshotBatchItem, choice: PreviousChoice | undefined, before: ParentItem | undefined,
  snapshot: WorkflowRunSnapshot, place: Place, deps: ResumeBatchDeps,
): Promise<Read> {
  const { threadId } = item;
  const { server, parent } = place;
  const sub = deps.runs.lastWorktree(threadId);
  // One on another server is there too: the look into it says why it cannot be gone on in.
  const present = sub !== null && (sub.serverName !== server.name || await deps.transportFactory.getFileOps(server).stat(sub.path) !== null);
  const request: Omit<WorkspaceRequest, 'mode' | 'workBranch' | 'previous'> = {
    taskId: threadId, server, workingDir: place.workingDir, allowedRoot: place.allowedRoot, baseBranch: place.from,
  };
  const workspace = present ? await checkWorkspace({ ...request, mode: 'continue', workBranch: null, previous: sub }, deps) : null;
  const usable = workspace?.continues ?? null;
  const head = usable ? await git(deps, server, usable.path, ['rev-parse', '--verify', 'HEAD']) : null;

  const attempt = before ? deps.items.latestAttempt(deps.items.origin(before.id)) : null;
  const latest = deps.runs.latest(threadId);
  const merged = attempt?.mergedCommit ?? null;
  let work: PreviousWork | null = null;
  if (before) {
    const done = before.state === 'done';
    const ranSince = attempt?.childRunId == null || latest?.id !== attempt.childRunId;
    work = {
      done,
      sameFingerprint: before.fingerprint === itemFingerprint(snapshot, item),
      ranSince,
      mergedIn: done && merged !== null && parent !== null && await isAncestor(deps, server, parent.path, merged, parent.head),
      // Commits of its branch that what was taken in does not have, also ones no run of AZITO made.
      committedSince: done && merged !== null && head !== null && !await isAncestor(deps, server, usable!.path, head, merged),
      mergeOnly: !ranSince && latest?.status === 'review' && usable !== null && unaccounted(usable, deps.db, latest.id) === 0,
    };
  }
  const facts = { before: work, worktree: present };
  const decision = carryOver({ ...facts, choice });

  const problems: StartProblem[] = [];
  if (decision.refused) problems.push(problem(decision.refused, `Thread ${threadId} ${REFUSALS[decision.refused]}`));
  let resume: SnapshotItemResume | undefined;
  if (decision.verdict === 'carry') {
    resume = { kind: 'carry', fromItemId: before!.id, fingerprint: before!.fingerprint, commit: merged! };
  } else if (decision.verdict === 'new') {
    problems.push(...(await checkWorkspace({ ...request, mode: 'new', workBranch: null, previous: null }, deps)).problems);
  } else if (decision.verdict !== 'choose') {
    problems.push(...workspace!.problems);
    if (usable && decision.verdict === 'continue') {
      const { path, branch, uncommittedFiles } = usable;
      resume = { kind: 'continue', path, branch, head: head!, uncommittedFiles, lastRunId: latest!.id };
    } else if (usable) {
      resume = { kind: 'merge', childRunId: attempt!.childRunId!, path: usable.path, branch: usable.branch, head: head! };
    }
  }

  let worktree: ItemResumeView['worktree'] = null;
  if (usable) {
    const baseBranch = deps.runs.lastWorktreeBase(threadId);
    // A branch of a batch before started from the parent's own.
    const own = [snapshot.target.branches.base, snapshot.target.continues?.branch];
    worktree = {
      branch: usable.branch,
      baseBranch,
      commits: Number(await git(deps, server, usable.path, ['rev-list', '--count', `${place.from}..${head}`])),
      otherBase: baseBranch !== null && !own.includes(baseBranch),
    };
  }
  const laterCommits = decision.verdict === 'carry'
    ? Number(await git(deps, server, parent!.path, ['rev-list', '--first-parent', '--no-merges', '--count', `${merged}..${parent!.head}`]))
    : null;
  return {
    resume,
    view: { verdict: decision.verdict, changed: decision.changed, choices: choicesOf(facts), worktree, laterCommits },
    problems: problems.map((found) => ({ ...found, threadId })),
  };
}

function previousView(parentId: number, item: ParentItem, deps: ResumeBatchDeps): PreviousItemView {
  const made = deps.store.snapshot({ taskId: parentId, runId: item.runId });
  return {
    threadId: item.threadId,
    title: deps.tasks.findThreadTask(item.threadId)!.title,
    state: item.state,
    request: made?.batch?.items.find((each) => each.threadId === item.threadId)?.request ?? null,
    after: item.after,
  };
}

/**
 * What a batch asked for makes of the batches the thread carried out before and of the worktrees its sub-threads have.
 * The preview and the look before a start both make it, so that what has changed in between shows in the fingerprint.
 */
export async function resumeBatch(input: ResumeInput, deps: ResumeBatchDeps): Promise<ResumedBatch> {
  const all = deps.items.ofParent(input.parentId);
  const problems = unsettled(all, deps);
  const worktree = input.target.continues?.path;
  // The newest item of each sub-thread, of the batches that worked in the worktree the run goes on in.
  const before = new Map(all.filter((item) => worktree !== undefined && item.worktreePath === worktree).map((item) => [item.threadId, item]));
  const previous = [...before.values()].map((item) => previousView(input.parentId, item, deps));
  const views = new Map<number, ItemResumeView>();

  const { snapshot } = input;
  const place = snapshot?.batch ? await placeOf(input, deps) : null;
  if (!snapshot?.batch || !place) return { snapshot, problems, views, previous };

  const choices = new Map(input.asked.map((item) => [item.threadId, item.previous]));
  const items = await mapWithConcurrency([...snapshot.batch.items], READ_AT_ONCE, async (item): Promise<SnapshotBatchItem> => {
    // What is not a sub-thread of this one has its reason already, and nothing of it is read.
    if (deps.threads.find(item.threadId)?.parentId !== input.parentId) return item;
    try {
      const read = await readItem(item, choices.get(item.threadId), before.get(item.threadId), snapshot, place, deps);
      views.set(item.threadId, read.view);
      problems.push(...read.problems);
      return read.resume ? { ...item, resume: read.resume } : item;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      problems.push({ ...problem('item_unreadable', `Thread ${item.threadId} could not be read: ${message}`, message), threadId: item.threadId });
      return item;
    }
  });
  const excluded = [...before.keys()].filter((id) => !choices.has(id)).sort((a, b) => a - b);
  return {
    snapshot: {
      ...snapshot,
      batch: { ...snapshot.batch, items, ...(place.parent && { resume: { parentHead: place.parent.head, excluded } }) },
    },
    problems: problems.sort((a, b) => (a.threadId ?? 0) - (b.threadId ?? 0)),
    views,
    previous,
  };
}
