import type { RunRef } from './Run';

/**
 * Which run a failed operation was writing to, carried on its error. A caller that records the failure uses it instead of the
 * run it saw before the operation (which may since have been replaced by the one the operation made) and instead of asking
 * for the newest again (which may be yet another).
 */
const failures = new WeakMap<object, RunFailure>();

export interface RunFailure {
  run: RunRef;
  /** The operation already set the run's status and announced it: the caller must not do it again. */
  recorded: boolean;
}

export function failedInRun<T>(err: T, run: RunRef, { recorded = false }: { recorded?: boolean } = {}): T {
  if (typeof err === 'object' && err !== null) failures.set(err, { run, recorded });
  return err;
}

export function runFailureOf(err: unknown): RunFailure | null {
  return typeof err === 'object' && err !== null ? failures.get(err) ?? null : null;
}
