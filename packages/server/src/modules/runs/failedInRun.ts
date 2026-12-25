import type { RunRef } from './Run';

/**
 * Which run a failed operation was writing to, carried on its error. A caller that records the failure uses it instead of the
 * run it saw before the operation (which may since have been replaced by the one the operation made) and instead of asking
 * for the newest again (which may be yet another).
 */
const runOfError = new WeakMap<object, RunRef>();

export function failedInRun<T>(err: T, run: RunRef): T {
  if (typeof err === 'object' && err !== null) runOfError.set(err, run);
  return err;
}

export function runOfFailure(err: unknown): RunRef | null {
  return typeof err === 'object' && err !== null ? runOfError.get(err) ?? null : null;
}
