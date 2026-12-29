import { collectAncestors } from '../stepRules';
import type { SnapshotStep } from '../snapshot/RunSnapshotContent';
import { stepKindOf } from './stepKinds';
import { stepProgress, type StepProgress, type StepStatus } from './stepStatus';
import type { StepAction, StepRow } from './StepRow';

const UNSETTLED: readonly StepStatus[] = ['running', 'waiting', 'exhausted', 'ready', 'pending'];

/**
 * The parts of the graph that are gone back over together: what each `on_fail` target leads to, merged where they
 * overlap. They depend on the graph only.
 */
function rewindRegions(steps: readonly SnapshotStep[], ancestors: Map<string, Set<string>>): Set<string>[] {
  let regions: Set<string>[] = [];
  for (const { onFail } of steps) {
    if (onFail === undefined) continue;
    const scope = new Set(steps.filter((s) => s.id === onFail || ancestors.get(s.id)!.has(onFail)).map((s) => s.id));
    const overlapping = regions.filter((region) => [...scope].some((id) => region.has(id)));
    for (const region of overlapping) for (const id of region) scope.add(id);
    regions = [...regions.filter((region) => !overlapping.includes(region)), scope];
  }
  return regions;
}

function startStep(progress: StepProgress, causes: number[]): StepAction {
  const { step } = progress;
  const attempt = progress.attempt + 1;
  if (stepKindOf(step) === null) return { type: 'hold', stepId: step.id, attempt, reason: 'unknown_step_kind', causes };
  if (step.profiles === undefined) throw new Error(`Agent step "${step.id}" has no profiles in its snapshot`);
  return { type: 'start', stepId: step.id, attempt, profiles: step.profiles, causes };
}

/**
 * Goes back over a region once nothing in it can go on any more, so that which steps are asked how often does not
 * depend on the order in which the partners returned.
 */
function rewind(
  region: Set<string>,
  progress: Map<string, StepProgress>,
  ancestors: Map<string, Set<string>>,
): StepAction[] {
  const inRegion = [...progress.values()].filter((p) => region.has(p.step.id));
  if (inRegion.some((p) => UNSETTLED.includes(p.status))) return [];
  const causes = inRegion.filter((p) => p.status === 'failed');
  const targets = new Set(causes.map((p) => p.step.onFail!));
  const first = [...targets].filter((id) => ![...ancestors.get(id)!].some((ancestor) => targets.has(ancestor)));
  return first.map((target) => {
    const rows = causes
      .filter((p) => p.step.onFail === target || ancestors.get(p.step.onFail!)!.has(target))
      .flatMap((p) => p.rows.filter((row) => row.state === 'failed').map((row) => row.id));
    return startStep(progress.get(target)!, rows);
  });
}

/** The failures that have no retry left wait for a person; the successful partners of a failed step do not. */
function settleFailures({ status, rows }: StepProgress): StepAction[] {
  if (status !== 'failed' && status !== 'exhausted') return [];
  return rows.flatMap((row): StepAction[] => {
    if (row.state === 'confirm' && row.reason === null) return [{ type: 'settle', rowId: row.id }];
    if (row.state === 'failed' && status === 'exhausted') {
      return [{ type: 'confirm', rowId: row.id, reason: row.reason === null ? 'max_retries' : `max_retries: ${row.reason}` }];
    }
    return [];
  });
}

/** What to do next, from the snapshot's steps and the run's rows alone. No side effects. */
export function decideNext(steps: readonly SnapshotStep[], rows: readonly StepRow[]): StepAction[] {
  const progress = stepProgress(steps, rows);
  const all = [...progress.values()];
  if (all.every((p) => p.status === 'complete')) return [{ type: 'finish' }];
  const ancestors = collectAncestors(steps);
  return [
    ...all.flatMap(settleFailures),
    ...all.filter((p) => p.status === 'ready').map((p) => startStep(p, [])),
    ...rewindRegions(steps, ancestors).flatMap((region) => rewind(region, progress, ancestors)),
  ];
}
