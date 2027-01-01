// Whether a run finished with a batch that took nothing in. As with a stop, nothing records it on the run: the row of
// its `threads` step says so in its reason.
import { NOTHING_MERGED } from '@azito/shared';

/** Such a run is `review` like any finished one; `archived` once its thread is put away. */
export function isRunNothingMerged(status: string, rows: ReadonlyArray<{ state: string; reason: string | null }>): boolean {
  return (status === 'review' || status === 'archived') && rows.some((row) => row.state === 'done' && row.reason === NOTHING_MERGED);
}

/** `isRunNothingMerged` of the row of `runs` named `run`, 0 or 1; 0 where the row is missing from an outer join. */
export function runNothingMergedSql(run: string): string {
  return `(COALESCE(${run}.status, '') IN ('review', 'archived') AND EXISTS (SELECT 1 FROM run_steps taken_none
    WHERE taken_none.run_id = ${run}.id AND taken_none.state = 'done' AND taken_none.reason = '${NOTHING_MERGED}'))`;
}
