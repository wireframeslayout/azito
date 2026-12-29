/**
 * One run of `run` at a time. A call made while one is on its way gets the single run that starts after it, so what it
 * answers was asked after the call. `run` does not reject.
 */
export function latestOnly<T>(run: () => Promise<T>): () => Promise<T> {
  let current: Promise<T> | null = null;
  let next: Promise<T> | null = null;
  const start = () => {
    current = run().finally(() => { current = null; });
    return current;
  };
  return () => {
    if (next) return next;
    if (!current) return start();
    next = current.then(() => {
      next = null;
      return start();
    });
    return next;
  };
}
