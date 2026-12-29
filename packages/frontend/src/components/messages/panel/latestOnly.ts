/**
 * One run of `run` at a time. A call made while one is on its way gets the single run that starts after it, so what it
 * answers was asked after the call. `wanted` is asked right before a run starts: it does not start, and answers null, when
 * nobody who waits for it still wants it. `run` does not reject.
 */
export function latestOnly<T>(run: () => Promise<T>): (wanted: () => boolean) => Promise<T | null> {
  let current: Promise<T> | null = null;
  let next: Promise<T | null> | null = null;
  let waiting: Array<() => boolean> = [];
  const start = (): Promise<T | null> => {
    if (!waiting.some((wanted) => wanted())) return Promise.resolve(null);
    current = run().finally(() => { current = null; });
    return current;
  };
  return (wanted) => {
    if (next) {
      waiting.push(wanted);
      return next;
    }
    waiting = [wanted];
    if (!current) return start();
    next = current.then(() => {
      next = null;
      return start();
    });
    return next;
  };
}
