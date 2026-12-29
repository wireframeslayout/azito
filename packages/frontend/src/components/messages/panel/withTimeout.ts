import i18n from '../../../i18n';

const READ_TIMEOUT_MS = 30_000;

/** A request that is given up after 30 seconds: an answer that never comes would hold back every read after it. */
export async function withTimeout<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(i18n.t('chat:messaging.timeout'))), READ_TIMEOUT_MS);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
