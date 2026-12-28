import type { SqliteDatabase } from '../../shared/db/Database';
import type { RunEngine, RunRef } from './Run';
import { RunEngineUnsupportedError } from './runEngine';

export interface RunWriteOptions {
  /**
   * The only exception to the run-engine guard: a write whose purpose is to set the run's status to `archived`.
   * Archive and deletion are outside this change, so they keep working as they are. Every other write to a `steps` run
   * is refused. Callers pass this only for such an archive-status write and nothing else.
   */
  readonly archivedStatusWrite?: boolean;
}

/**
 * The one function through which the current execution system changes an existing run (`runs` rows and the snapshots
 * kept on one). The engine is read and judged in the same transaction as the write; a `steps` run is refused with
 * {@link RunEngineUnsupportedError} without writing anything.
 *
 * The only exception is writing the status `archived` (see {@link RunWriteOptions.archivedStatusWrite}): no other write
 * to a `steps` run is allowed.
 *
 * Making a new run row has its own function, {@link createRun}: there is no existing run's engine to judge then, and a
 * new run is `legacy`.
 */
export function writeRun<T>(
  db: SqliteDatabase,
  run: RunRef,
  apply: () => T,
  options?: RunWriteOptions,
): T {
  return db.transaction((): T => {
    const row = db.prepare('SELECT engine FROM runs WHERE id = ?').get(run.runId) as { engine: RunEngine } | undefined;
    if (row?.engine === 'steps' && options?.archivedStatusWrite !== true) {
      throw new RunEngineUnsupportedError(run.taskId, row.engine);
    }
    return apply();
  })();
}

/**
 * {@link writeRun} of the new execution system: the one function through which it changes a run and the rows of its steps.
 * Anything but a `steps` run is refused without writing anything.
 */
export function writeStepsRun<T>(db: SqliteDatabase, run: RunRef, apply: () => T): T {
  return db.transaction((): T => {
    const row = db.prepare('SELECT engine FROM runs WHERE id = ?').get(run.runId) as { engine: RunEngine } | undefined;
    if (!row) throw new Error(`Run ${run.runId} of task ${run.taskId} is gone`);
    if (row.engine !== 'steps') throw new RunEngineUnsupportedError(run.taskId, row.engine);
    return apply();
  })();
}

/**
 * Makes a new run row. There is no existing run to judge, so this does not hold the engine guard; it is for inserting the
 * `runs` row only (a new run is always `legacy`). Any change to an existing run goes through {@link writeRun}.
 */
export function createRun<T>(db: SqliteDatabase, apply: () => T): T {
  return db.transaction((): T => apply())();
}
