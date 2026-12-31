// What is looked at before a fire is started. Nothing is written here.
import type { RunRef } from '../runs/Run';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import type { ThreadArchiveService } from '../threads/ThreadArchiveService';
import { hashRunSnapshot } from '../workflows/snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../workflows/snapshot/RunSnapshotContent';
import type { SqliteStepsRunStore } from '../workflows/steps/SqliteStepsRunStore';
import type { Automation } from './Automation';
import type { AutomationFire } from './AutomationFire';
import type { AutomationLook, AutomationPreview } from './AutomationPreview';
import { MISSED_AFTER_MS } from './dueTime';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

/** Why a fire is not to be started as things are now. */
export type Refusal =
  | { type: 'cancel'; reason: 'cancelled_by_user' | 'automation_off' | 'settings_changed' | 'thread_archived' }
  | { type: 'skip'; reason: 'hub_was_stopped' | 'superseded' | 'waiting_for_person' | 'busy' }
  /** Not now: something that may yet not happen is under way, or the hub may not start anything. The fire stays. */
  | { type: 'wait' };

export type DueVerdict =
  | { type: 'start'; snapshot: WorkflowRunSnapshot; fingerprint: string }
  | Refusal
  /** What would run is not what a person approved. */
  | { type: 'changed' }
  /** It could not be looked at, so nothing can be compared. */
  | { type: 'failed'; reason: string; detail: string };

export interface DueCheckDeps {
  automations: Pick<SqliteAutomationRepository, 'find' | 'approvedFingerprint' | 'approvalNo' | 'nextAt'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  threadArchive: Pick<ThreadArchiveService, 'isArchiving'>;
  preview: Pick<AutomationPreview, 'look'>;
  fires: Pick<SqliteAutomationFireRepository, 'find' | 'hasNewerDue' | 'hasWaitingApproval'>;
  store: Pick<SqliteStepsRunStore, 'isWaitingForPerson'>;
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

function inTheWay(automation: Automation, work: FireWork, deps: DueCheckDeps): Refusal | null {
  const atWork = work.atWork(automation.id);
  const waiting = deps.fires.hasWaitingApproval(automation.id) || atWork.some((other) => {
    const run = work.runOf(other);
    return run !== null && deps.store.isWaitingForPerson(run);
  });
  if (waiting) return { type: 'skip', reason: 'waiting_for_person' };
  // A fire of the clock with no run is this one, or one that gives way to it or it to.
  const counted = atWork.filter((other) => other.kind !== 'due' || other.state !== 'reserved' || work.runOf(other) !== null);
  return counted.length >= automation.maxParallel ? { type: 'skip', reason: 'busy' } : null;
}

/**
 * Everything that can be read without waiting. A fire is held to it before what it would run is read, after, and at the
 * moment its run is made: whatever was waited for in between, the answer is of now. A fire that was tried is a person's
 * own: the automation being on, the time and the other runs have no say in it.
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
  return due ? outdated(fire, deps) ?? inTheWay(automation, work, deps) : null;
}

export async function checkDueFire(fire: AutomationFire, work: FireWork, deps: DueCheckDeps): Promise<DueVerdict> {
  const before = refusalNow(fire.id, work, deps);
  if (before) return before;

  let look: AutomationLook;
  try {
    look = await deps.preview.look(deps.automations.find(fire.automationId)!, fire.input);
  } catch (err) {
    return { type: 'failed', reason: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  const after = refusalNow(fire.id, work, deps);
  if (after) return after;
  const [first] = look.problems;
  if (first) return { type: 'failed', reason: first.code, detail: first.message };
  const snapshot = look.described.snapshot;
  if (!snapshot || look.fingerprint === null) {
    return { type: 'failed', reason: 'check_failed', detail: 'Not all of what would run could be read' };
  }
  if (look.fingerprint !== deps.automations.approvedFingerprint(fire.automationId)) return { type: 'changed' };
  return { type: 'start', snapshot, fingerprint: hashRunSnapshot(snapshot) };
}
