// What is looked at just before a fire of the clock is started, in this order. Nothing is written here.
import type { RunRef } from '../runs/Run';
import type { SqliteThreadRepository } from '../threads/SqliteThreadRepository';
import { hashRunSnapshot } from '../workflows/snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../workflows/snapshot/RunSnapshotContent';
import type { SqliteStepsRunStore } from '../workflows/steps/SqliteStepsRunStore';
import type { Automation } from './Automation';
import type { AutomationFire } from './AutomationFire';
import type { AutomationLook, AutomationPreview } from './AutomationPreview';
import { MISSED_AFTER_MS } from './dueTime';
import type { SqliteAutomationFireRepository } from './SqliteAutomationFireRepository';
import type { SqliteAutomationRepository } from './SqliteAutomationRepository';

export type DueVerdict =
  | { type: 'start'; snapshot: WorkflowRunSnapshot; fingerprint: string }
  | { type: 'cancel'; reason: 'automation_off' | 'settings_changed' | 'thread_archived' }
  | { type: 'skip'; reason: 'hub_was_stopped' | 'superseded' | 'waiting_for_person' | 'busy' }
  /** What would run is not what a person approved. */
  | { type: 'changed' }
  /** It could not be looked at, so nothing can be compared. */
  | { type: 'failed'; reason: string; detail: string };

export interface DueCheckDeps {
  automations: Pick<SqliteAutomationRepository, 'find' | 'approvedFingerprint' | 'nextAt'>;
  threads: Pick<SqliteThreadRepository, 'find'>;
  preview: Pick<AutomationPreview, 'look'>;
  fires: Pick<SqliteAutomationFireRepository, 'hasNewerDue' | 'hasWaitingApproval'>;
  store: Pick<SqliteStepsRunStore, 'isWaitingForPerson'>;
  now(): number;
}

/** The fires of an automation at work, as the runner of fires knows them. */
export interface FiresAtWork {
  atWork(automationId: number): AutomationFire[];
  runOf(fire: AutomationFire): RunRef | null;
}

/** Why the fire is not to be started any more as the hub is now, whatever it would run. */
function calledOff(fire: AutomationFire, deps: DueCheckDeps): DueVerdict | null {
  const automation = deps.automations.find(fire.automationId);
  if (!automation?.enabled) return { type: 'cancel', reason: 'automation_off' };
  if (automation.rev !== fire.automationRev) return { type: 'cancel', reason: 'settings_changed' };
  if (deps.threads.find(automation.threadId)?.archivedAt !== null) return { type: 'cancel', reason: 'thread_archived' };
  return null;
}

/** A fire that waited too long, or for which a later time has come: only the newest one is made up for. */
function outdated(fire: AutomationFire, deps: DueCheckDeps): DueVerdict | null {
  if (deps.now() - Date.parse(fire.dueAt!) > MISSED_AFTER_MS) return { type: 'skip', reason: 'hub_was_stopped' };
  const nextAt = deps.automations.nextAt(fire.automationId);
  const passed = nextAt !== null && Date.parse(nextAt) <= deps.now();
  return passed || deps.fires.hasNewerDue(fire.automationId, fire.id) ? { type: 'skip', reason: 'superseded' } : null;
}

function inTheWay(automation: Automation, work: FiresAtWork, deps: DueCheckDeps): DueVerdict | null {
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

export async function checkDueFire(fire: AutomationFire, work: FiresAtWork, deps: DueCheckDeps): Promise<DueVerdict> {
  const before = calledOff(fire, deps) ?? outdated(fire, deps);
  if (before) return before;

  let look: AutomationLook;
  try {
    look = await deps.preview.look(deps.automations.find(fire.automationId)!, fire.input);
  } catch (err) {
    return { type: 'failed', reason: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  // Read again: the thread may have been put away, or the automation paused, while it was looked at.
  const after = calledOff(fire, deps);
  if (after) return after;
  const [first] = look.problems;
  if (first) return { type: 'failed', reason: first.code, detail: first.message };
  const snapshot = look.described.snapshot;
  if (!snapshot || look.fingerprint === null) {
    return { type: 'failed', reason: 'check_failed', detail: 'Not all of what would run could be read' };
  }
  if (look.fingerprint !== deps.automations.approvedFingerprint(fire.automationId)) return { type: 'changed' };

  return inTheWay(deps.automations.find(fire.automationId)!, work, deps)
    ?? { type: 'start', snapshot, fingerprint: hashRunSnapshot(snapshot) };
}
