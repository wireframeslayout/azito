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
 * The one function through which the current execution system changes a run (`runs` rows and the snapshots kept on one).
 * The engine is read and judged in the same transaction as the write; a `steps` run is refused with
 * {@link RunEngineUnsupportedError} without writing anything.
 *
 * The only exception is writing the status `archived` (see {@link RunWriteOptions.archivedStatusWrite}): no other write
 * to a `steps` run is allowed.
 *
 * `run` is null only when inserting a new run row that does not exist yet; there is no existing run's engine to judge
 * then, and a new run is `legacy`.
 */
export function writeRun<T>(
  db: SqliteDatabase,
  run: RunRef | null,
  apply: () => T,
  options?: RunWriteOptions,
): T {
  return db.transaction((): T => {
    if (run !== null) {
      const row = db.prepare('SELECT engine FROM runs WHERE id = ?').get(run.runId) as { engine: RunEngine } | undefined;
      if (row?.engine === 'steps' && options?.archivedStatusWrite !== true) {
        throw new RunEngineUnsupportedError(run.taskId, row.engine);
      }
    }
    return apply();
  })();
}
