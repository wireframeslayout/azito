import type { StepFiles } from '@azito/contract';
import type { SqliteDatabase } from '../../../shared/db/Database';
import { unreadableWarner, type Unreadable } from '../../../shared/readEach';
import type { SnapshotStep, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { canRecheck } from './approval';
import { hubPart, reasonPartsOf, type ReasonPart } from './reasonParts';
import { laneName } from './laneName';
import { SqliteRunStepRepository, type WaitingStepRow } from './SqliteRunStepRepository';
import { SqliteStepsRunStore, type StepQuestion, type WaitingRun } from './SqliteStepsRunStore';
import { lanesOf } from './stepKinds';
import { REQUEST_QUESTION_PREFIX } from './StepRuntime';
import { stepProgress } from './stepStatus';
import { confirmRev, heldRev, previousSummaries, questionRev, type PreviousSummary } from './waitingRev';

/** A step, or a question of one, as it stands: waiting for a person, or closed. */
export interface WaitingStep {
  /** `held`: the run cannot be moved on, so there is nothing to answer. `closed`: it waits for nothing any more. */
  type: 'confirm' | 'question' | 'held' | 'closed';
  /** The row that names it. */
  rowId: number;
  rev: string;
  runId: number;
  taskId: number;
  projectId: number | null;
  stepId: string;
  /** The step in the snapshot; null when the snapshot cannot be read. */
  step: SnapshotStep | null;
  attempt: number;
  /** The step's name; its ID when the snapshot cannot be read. */
  label: string;
  sessionId: number | null;
  createdAt: string;
  /** The rows of the step's attempt that the person decides on; of a question, the one that asked. */
  rows: WaitingStepRow[];
  question: StepQuestion | null;
}

export interface WaitingStepPartner {
  name: string | null;
  profile: string | null;
  state: string;
  reason: string | null;
  summary: string | null;
  /** The hub wrote the summary itself, not a partner. */
  byHub: boolean;
  choice: string | null;
  files: StepFiles | null;
  sessionNumber: number | null;
}

/** What is needed to decide. Of the snapshot's profiles only the name is here: their arguments are not to be shown. */
export interface WaitingStepDetail {
  /** Why it waits, first: a run that goes on past a failure says so before anything else. */
  reasons: string[];
  /** Of each of `reasons`, by its place, its parts. */
  reasonParts: ReasonPart[][];
  workflow: string | null;
  stepId: string;
  stepLabel: string;
  attempt: number;
  question: string | null;
  /** The answers of an evaluation; null for any other step. */
  choices: string[] | null;
  /** What waits is a push the hub has not found done: it can be looked at again, or the run stopped. */
  canRecheck: boolean;
  partners: WaitingStepPartner[];
  /** What the steps before returned. */
  previous: PreviousSummary[];
}

/** A run with its rows and its snapshot, read once. */
interface RunState {
  run: Omit<WaitingRun, 'questions'>;
  rows: WaitingStepRow[];
  snapshot: WorkflowRunSnapshot | null;
  questions: StepQuestion[];
}

const latest = (times: Array<string | null>): string | null => times.reduce<string | null>(
  (found, time) => (time !== null && (found === null || time > found) ? time : found), null,
);

function entryOf(
  { run }: RunState, snapshot: WorkflowRunSnapshot | null, type: WaitingStep['type'], rows: WaitingStepRow[],
  more: { rev: string; createdAt: string; question?: StepQuestion },
): WaitingStep {
  const [{ id, stepId, attempt, sessionId }] = rows;
  const step = snapshot?.steps.find((s) => s.id === stepId) ?? null;
  return {
    type, rows, step, rowId: id, stepId, attempt, sessionId,
    runId: run.runId, taskId: run.taskId, projectId: run.projectId,
    label: step?.label ?? stepId,
    question: more.question ?? null,
    rev: more.rev,
    createdAt: more.createdAt,
  };
}

const previousOfStep = (snapshot: WorkflowRunSnapshot, stepId: string, rows: readonly WaitingStepRow[]): PreviousSummary[] => (
  previousSummaries(snapshot, snapshot.steps.find((step) => step.id === stepId)!, rows)
);

/** A run that cannot be moved on shows one item: its newest row, which also stands for what it was asked. */
function heldEntry(state: RunState): WaitingStep[] {
  const newest = state.rows.at(-1);
  if (!newest) return [];
  return [entryOf(state, null, 'held', [newest], { rev: heldRev(newest.id), createdAt: newest.endedAt ?? newest.startedAt })];
}

function confirmEntries(state: RunState, snapshot: WorkflowRunSnapshot): WaitingStep[] {
  return [...stepProgress(snapshot.steps, state.rows).values()].flatMap((progress) => {
    if (progress.status !== 'waiting') return [];
    const ids = new Set(progress.rows.filter((row) => row.state === 'confirm').map((row) => row.id));
    // By row ID, the first of which names the item.
    const rows = state.rows.filter((row) => ids.has(row.id));
    return [entryOf(state, snapshot, 'confirm', rows, {
      rev: confirmRev(rows, previousOfStep(snapshot, progress.step.id, state.rows)),
      createdAt: latest(rows.map((row) => row.endedAt)) ?? rows[0].startedAt,
    })];
  });
}

/** A permission request is asked by its conversation, so the run's copy of it is left out. */
function questionEntries(state: RunState, snapshot: WorkflowRunSnapshot): WaitingStep[] {
  return state.questions.flatMap((question) => {
    const row = state.rows.find((r) => r.id === question.stepRowId);
    if (row?.state !== 'running' || question.questionId.startsWith(REQUEST_QUESTION_PREFIX)) return [];
    return [entryOf(state, snapshot, 'question', [row], {
      rev: questionRev(question.questionId, question.text, previousOfStep(snapshot, row.stepId, state.rows)), createdAt: row.startedAt, question,
    })];
  });
}

const entriesOf = (state: RunState): WaitingStep[] => (state.snapshot
  ? [...confirmEntries(state, state.snapshot), ...questionEntries(state, state.snapshot)]
  : heldEntry(state));

function partnerOf(step: SnapshotStep | undefined, row: WaitingStepRow): WaitingStepPartner {
  return {
    name: step ? laneName({ stepId: row.stepId, lane: row.lane, lanes: lanesOf(step), profile: row.profile }) : null,
    profile: row.profile,
    state: row.state,
    reason: row.reason,
    summary: row.summary,
    byHub: step?.kind === 'threads',
    choice: row.choice,
    files: row.files,
    sessionNumber: row.sessionNumber,
  };
}

/** What of the `steps` runs waits for a person. */
export class WaitingSteps {
  private rows: SqliteRunStepRepository;
  private store: SqliteStepsRunStore;
  private unreadable: Unreadable;

  constructor(db: SqliteDatabase, warn: (message: string) => void) {
    this.rows = new SqliteRunStepRepository(db);
    this.store = new SqliteStepsRunStore(db);
    this.unreadable = unreadableWarner('[waiting-items] workflow run', warn);
  }

  /** All that waits. The number of queries does not grow with the number of runs; a run that cannot be read hides no other. */
  list(): WaitingStep[] {
    return this.read(this.store.waiting(this.unreadable)).flatMap((state) => this.entries(state));
  }

  /** What `rowId` names now, also when nothing waits for it any more; null when there is no such row. */
  find(rowId: number): WaitingStep | null {
    const place = this.store.placeOfRow(rowId);
    if (!place) return null;
    const waiting = this.store.waiting(this.unreadable).find((run) => run.runId === place.runId);
    const [state] = this.read([waiting ?? { ...place, questions: [] }]);
    const open = waiting && this.entries(state).find((entry) => entry.rowId === rowId);
    if (open) return open;
    const row = state.rows.find((r) => r.id === rowId)!;
    const createdAt = row.endedAt ?? row.startedAt;
    // Of a run that cannot be moved on, a row the list may have shown before is held, not closed: an answer given to it
    // is refused for that reason.
    if (waiting && !state.snapshot && (row.state === 'running' || row.state === 'confirm')) {
      return entryOf(state, null, 'held', [row], { rev: heldRev(row.id), createdAt });
    }
    return entryOf(state, state.snapshot, 'closed', [row], { rev: confirmRev([row], []), createdAt });
  }

  detail(entry: WaitingStep): WaitingStepDetail {
    const rows = this.rows.listWaiting([entry.runId]);
    const snapshot = this.store.snapshots([entry.runId], this.unreadable).get(entry.runId) ?? null;
    const step = snapshot?.steps.find((s) => s.id === entry.stepId);
    const partners = rows.filter((row) => row.stepId === entry.stepId && row.attempt === entry.attempt);
    const said = partners.filter((row) => row.reason !== null);
    const reasons = said.map((row) => row.reason!);
    const reasonParts = said.map((row) => reasonPartsOf(row.reason, row.reasonParts));
    return {
      reasons: entry.type === 'held' ? ['snapshot_mismatch', ...reasons] : reasons,
      reasonParts: entry.type === 'held' ? [[hubPart('snapshot_mismatch')], ...reasonParts] : reasonParts,
      workflow: snapshot?.workflow.label ?? null,
      stepId: entry.stepId,
      stepLabel: entry.label,
      attempt: entry.attempt,
      question: entry.question?.text ?? null,
      choices: step?.kind === 'evaluate' ? step.choices : null,
      canRecheck: entry.type === 'confirm' && step !== undefined && canRecheck(step, entry.rows),
      partners: partners.sort((a, b) => a.lane - b.lane).map((row) => partnerOf(step, row)),
      previous: snapshot && step ? previousSummaries(snapshot, step, rows) : [],
    };
  }

  /** Nothing of a run that cannot be read: it hides no other. */
  private entries(state: RunState): WaitingStep[] {
    try {
      return entriesOf(state);
    } catch (err) {
      this.unreadable(state.run.runId, err);
      return [];
    }
  }

  private read(runs: WaitingRun[]): RunState[] {
    const ids = runs.map((run) => run.runId);
    const rows = this.rows.listWaiting(ids);
    const snapshots = this.store.snapshots(ids, this.unreadable);
    return runs.map(({ questions, ...run }) => ({
      run,
      questions,
      rows: rows.filter((row) => row.runId === run.runId),
      snapshot: snapshots.get(run.runId) ?? null,
    }));
  }
}
