// Whether a run ended because a person stopped it. Nothing records it on the run: its steps say so in their reason.

/** What the stop writes at the head of the reason of every step it calls off. */
export const STOPPED_BY_PERSON = 'stopped_by_user';

export function isStoppedByPerson(reason: string | null): boolean {
  return reason?.startsWith(STOPPED_BY_PERSON) ?? false;
}

/** A run that was stopped is `failed`, as one that failed or was replaced is. */
export function isRunStoppedByPerson(status: string, rows: ReadonlyArray<{ reason: string | null }>): boolean {
  return status === 'failed' && rows.some((row) => isStoppedByPerson(row.reason));
}

/** `isRunStoppedByPerson` of the row of `runs` named `run`, 0 or 1; 0 where the row is missing from an outer join. */
export function runStoppedByPersonSql(run: string): string {
  return `(${run}.status IS 'failed' AND EXISTS (SELECT 1 FROM run_steps stopped
    WHERE stopped.run_id = ${run}.id AND substr(stopped.reason, 1, ${STOPPED_BY_PERSON.length}) = '${STOPPED_BY_PERSON}'))`;
}
