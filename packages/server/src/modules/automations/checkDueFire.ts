// What is looked at before a fire is started. Nothing is written here.
import type { RunRef } from '../runs/Run';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { ThreadArchiveService } from '../threads/ThreadArchiveService';
import { hashRunSnapshot } from '../workflows/snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../workflows/snapshot/RunSnapshotContent';
import type { SqliteStepsRunStore } from '../workflows/steps/SqliteStepsRunStore';
import type { Automation } from './Automation';
import type { AutomationFire, FireInput } from './AutomationFire';
import type { AutomationLook, AutomationPreview } from './AutomationPreview';
import { MISSED_AFTER_MS } from './dueTime';
import { approvalNeed } from './issues/approvalNeed';
import type { IssuesTarget } from './issues/issueInput';
import { isReadHeld, readHoldUntil } from './issues/readHold';
import { becamePublic, recheckIssue, type Recheck, type RecheckDeps } from './issues/recheckIssue';
import type { SqliteAutomationIssueRepository } from './issues/SqliteAutomationIssueRepository';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

/** Why a fire is not to be started as things are now. */
export type Refusal =
  | {
    type: 'cancel';
    reason: 'cancelled_by_user' | 'automation_off' | 'settings_changed' | 'thread_archived'
    | 'issue_closed' | 'label_removed' | 'issue_gone' | 'repository_moved';
  }
  | { type: 'skip'; reason: 'hub_was_stopped' | 'superseded' | 'waiting_for_person' | 'busy' | 'input_too_large' }
  /** Not now: something that may yet not happen is under way, the hub may not start anything, or an issue cannot be read. */
  | { type: 'wait'; reason?: 'issue_unreadable' | 'busy' | 'trial_running' | 'insufficient_resources' };

export type DueVerdict =
  | { type: 'start'; snapshot: WorkflowRunSnapshot; fingerprint: string }
  | Refusal
  /** What would run is not what a person approved. */
  | { type: 'changed' }
  /** A person is to be asked: the issue reads differently, or is not to start without one any more. */
  | { type: 'ask_again'; input: FireInput; reason: string }
  /** It could not be looked at, so nothing can be compared. */
  | { type: 'failed'; reason: string; detail: string };

export interface DueCheckDeps {
  automations: Pick<SqliteAutomationRepository, 'find' | 'approvedFingerprint' | 'approvalNo' | 'nextAt'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  threadArchive: Pick<ThreadArchiveService, 'isArchiving'>;
  preview: Pick<AutomationPreview, 'look'>;
  fires: Pick<SqliteAutomationFireRepository, 'find' | 'hasNewerDue' | 'hasWaitingApproval'>;
  store: Pick<SqliteStepsRunStore, 'isWaitingForPerson'>;
  recheck: RecheckDeps;
  issues: Pick<SqliteAutomationIssueRepository, 'readState' | 'holdReads'>;
  isBlocked(): boolean;
  now(): number;
}

/** The fires of an automation, as the runner of fires knows them. */
export interface FireWork {
  atWork(automationId: number): AutomationFire[];
  runOf(fire: AutomationFire): RunRef | null;
  /** Whether the automation is being changed, turned off or removed. */
  isHeld(automationId: number): boolean;
}

/** A `due` fire runs only under the settings and the approval it was made under. */
function withdrawn(fire: AutomationFire, automation: Automation, deps: DueCheckDeps): Refusal | null {
  if (!automation.enabled) return { type: 'cancel', reason: 'automation_off' };
  const same = automation.rev === fire.automationRev && deps.automations.approvalNo(automation.id) === fire.approvalNo;
  return same ? null : { type: 'cancel', reason: 'settings_changed' };
}

/** A fire that waited too long, or for which a later time has come: only the newest one is made up for. */
function outdated(fire: AutomationFire, deps: DueCheckDeps): Refusal | null {
  const dueAt = Date.parse(fire.dueAt!);
  if (deps.now() - dueAt > MISSED_AFTER_MS) return { type: 'skip', reason: 'hub_was_stopped' };
  // A clock set back makes the automation wait for this fire's own time again, which is not a later one.
  const nextAt = deps.automations.nextAt(fire.automationId);
  const passed = nextAt !== null && Date.parse(nextAt) > dueAt && Date.parse(nextAt) <= deps.now();
  return passed || deps.fires.hasNewerDue(fire.automationId, fire.id) ? { type: 'skip', reason: 'superseded' } : null;
}

/** The runs of the automation that count against its most. */
function atItsMost(automation: Automation, work: Pick<FireWork, 'atWork' | 'runOf'>): boolean {
  // A fire of `due` with no run is this one, or one that gives way to it or it to.
  const counted = work.atWork(automation.id)
    .filter((other) => other.kind !== 'due' || other.state !== 'reserved' || work.runOf(other) !== null);
  return counted.length >= automation.maxParallel;
}

/** Why a time finds nothing is to be done for the automation now. */
export function inTheWay(
  automation: Automation, work: Pick<FireWork, 'atWork' | 'runOf'>, deps: Pick<DueCheckDeps, 'fires' | 'store'>,
): Refusal | null {
  const waiting = deps.fires.hasWaitingApproval(automation.id) || work.atWork(automation.id).some((other) => {
    const run = work.runOf(other);
    return run !== null && deps.store.isWaitingForPerson(run);
  });
  if (waiting) return { type: 'skip', reason: 'waiting_for_person' };
  return atItsMost(automation, work) ? { type: 'skip', reason: 'busy' } : null;
}

/** Whether a person is trying the issue of this fire now. */
function beingTried(fire: AutomationFire, work: Pick<FireWork, 'atWork'>): boolean {
  const { repositoryId, number } = fire.input.issue!;
  return work.atWork(fire.automationId).some(({ kind, input: { issue } }) => (
    kind === 'trial' && issue?.repositoryId === repositoryId && issue.number === number
  ));
}

/**
 * Whether an older fire of an issue waits for room. The ones after it wait their turn without asking: each asking reads the
 * provider.
 */
function behindOneWaitingForRoom(fire: AutomationFire, work: Pick<FireWork, 'atWork'>): boolean {
  return work.atWork(fire.automationId).some((other) => (
    other.id < fire.id && other.kind === 'due' && other.state === 'reserved' && other.reason === 'insufficient_resources'
  ));
}

/**
 * Everything that can be read without waiting. A fire is held to it before what it would run is read, after, and at the
 * moment its run is made: whatever was waited for in between, the answer is of now. A fire that was tried is a person's
 * own: the automation being on, the time and the other runs have no say in it. Nor do the time and what waits for a person
 * for one of an issue, which a person approved: it waits for room.
 */
export function refusalNow(fireId: number, work: FireWork, deps: DueCheckDeps): Refusal | null {
  const fire = deps.fires.find(fireId);
  if (fire?.state !== 'reserved' || fire.cancelRequested) return { type: 'cancel', reason: 'cancelled_by_user' };
  const automation = deps.automations.find(fire.automationId);
  if (!automation) return { type: 'cancel', reason: 'automation_off' };
  const due = fire.kind === 'due';
  const gone = due ? withdrawn(fire, automation, deps) : null;
  if (gone) return gone;
  if (deps.threads.find(automation.threadId)?.archivedAt !== null) return { type: 'cancel', reason: 'thread_archived' };
  if (work.isHeld(automation.id) || deps.threadArchive.isArchiving(automation.threadId) || deps.isBlocked()) return { type: 'wait' };
  if (!due) return null;
  if (fire.input.issue) {
    if (beingTried(fire, work)) return { type: 'wait', reason: 'trial_running' };
    if (behindOneWaitingForRoom(fire, work)) return { type: 'wait', reason: 'insufficient_resources' };
    return atItsMost(automation, work) ? { type: 'wait', reason: 'busy' } : null;
  }
  return outdated(fire, deps) ?? inTheWay(automation, work, deps);
}

/** What is asked of the repository before what would run is looked at: a public one is not watched without a label. */
async function repositoryRefusal(automation: Automation & { target: IssuesTarget }, deps: DueCheckDeps): Promise<DueVerdict | null> {
  if (isReadHeld(deps.issues.readState(automation.id).retryAt, deps.now())) return { type: 'wait', reason: 'issue_unreadable' };
  const visibility = await becamePublic(automation.target, deps.recheck);
  if (visibility.type === 'unreadable') return unreadableWait(automation.id, visibility.retryAfterMs, deps);
  return visibility.type === 'public' ? { type: 'changed' } : null;
}

/** Not now, and not before the provider's own time where it named one. */
function unreadableWait(automationId: number, retryAfterMs: number | null, deps: DueCheckDeps): Refusal {
  if (retryAfterMs !== null) deps.issues.holdReads(automationId, readHoldUntil(deps.now(), retryAfterMs));
  return { type: 'wait', reason: 'issue_unreadable' };
}

/** A fire started without approval is held to the question again, by the record as it is now. */
async function unattendedRefusal(
  fire: AutomationFire, automation: Automation & { target: IssuesTarget },
  { issue, repository }: Extract<Recheck, { type: 'same' }>, deps: DueCheckDeps,
): Promise<DueVerdict | null> {
  const need = await approvalNeed(issue, repository, automation.target.allowedAuthors, deps.recheck);
  if (!need.required) return null;
  if (need.retryAfterMs !== null) deps.issues.holdReads(automation.id, readHoldUntil(deps.now(), need.retryAfterMs));
  return { type: 'ask_again', input: fire.input, reason: need.why ?? 'approval_required' };
}

/** The last thing waited for: the issue as it reads now, against the copy that was approved. */
async function issueRefusal(
  fire: AutomationFire, automation: Automation & { target: IssuesTarget }, deps: DueCheckDeps,
): Promise<DueVerdict | null> {
  const found = await recheckIssue(fire.input.issue!, automation.target, new Date(deps.now()).toISOString(), deps.recheck);
  switch (found.type) {
    case 'same': return fire.unattendedAuthorId === null ? null : unattendedRefusal(fire, automation, found, deps);
    case 'changed': return { type: 'ask_again', input: found.input, reason: 'body_changed' };
    case 'too_large': return { type: 'skip', reason: 'input_too_large' };
    case 'gone': return { type: 'cancel', reason: found.reason };
    case 'unreadable': return unreadableWait(automation.id, found.retryAfterMs, deps);
  }
}

export async function checkDueFire(fire: AutomationFire, work: FireWork, deps: DueCheckDeps): Promise<DueVerdict> {
  const before = refusalNow(fire.id, work, deps);
  if (before) return before;

  const automation = deps.automations.find(fire.automationId)!;
  // Its `rev` is the fire's, so an automation whose fire holds an issue has issues as its target.
  const ofIssue = fire.input.issue ? automation as Automation & { target: IssuesTarget } : null;
  if (ofIssue) {
    const refusal = await repositoryRefusal(ofIssue, deps);
    if (refusal) return refusalNow(fire.id, work, deps) ?? refusal;
  }

  let look: AutomationLook;
  try {
    look = await deps.preview.look(automation, fire.input);
  } catch (err) {
    return { type: 'failed', reason: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  const after = refusalNow(fire.id, work, deps);
  if (after) return after;
  const [first] = look.problems;
  // Not read is not a failure of an issue's fire: it waits, as for the issue itself.
  if (ofIssue && first?.code === 'repository_unreadable') return unreadableWait(automation.id, look.retryAfterMs, deps);
  if (first) return { type: 'failed', reason: first.code, detail: first.message };
  const snapshot = look.described.snapshot;
  if (!snapshot || look.fingerprint === null) {
    return { type: 'failed', reason: 'check_failed', detail: 'Not all of what would run could be read' };
  }
  if (look.fingerprint !== deps.automations.approvedFingerprint(fire.automationId)) return { type: 'changed' };
  if (ofIssue) {
    const refusal = await issueRefusal(fire, ofIssue, deps);
    const now = refusalNow(fire.id, work, deps);
    if (now) return now;
    if (refusal) return refusal;
  }
  return { type: 'start', snapshot, fingerprint: hashRunSnapshot(snapshot) };
}
