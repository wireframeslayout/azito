/** How long a list request may take before it counts as unanswered. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** `AbortSignal.timeout` without requiring it (older Safari lacks it). The timer is cleared once `run` settles. */
export async function withRequestTimeout<T>(run: (signal: AbortSignal) => Promise<T>, cancel?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  cancel?.addEventListener('abort', abort);
  const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
    // `cancel` may outlive many requests.
    cancel?.removeEventListener('abort', abort);
  }
}
