import i18n from 'i18next';

/** Codes the hub answers with instead of words, and the wording this UI already has for them. */
const CODE_WORDING: Record<string, string> = {
  agent_unreachable: 'transcript:promptBar.attach.error.agent_unreachable',
  agent_outdated: 'common:statusbar.unavailableReason.agent_outdated',
  mux_driver_unavailable: 'common:errors.muxUnavailable',
};

/** A reason as the user can read it: a known code is worded, an unknown one is shown with a sentence around it. */
export function readableReason(reason: string): string {
  if (!i18n.isInitialized || !/^[a-z]+(_[a-z0-9]+)+$/.test(reason)) return reason;
  const key = CODE_WORDING[reason];
  return key ? i18n.t(key) : i18n.t('common:errors.unknownCode', { code: reason });
}

/**
 * `api()` resolves with the response body whatever the HTTP status, so a failed mutation arrives as `{ error, message? }`.
 * Returns the text to show for such a body, or null when the body is not an error.
 */
export function errorMessageOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const { error, message } = body as { error?: unknown; message?: unknown };
  if (typeof error !== 'string') return null;
  return typeof message === 'string' && message ? message : error;
}

/** Waits for a change sent with `api()` and returns why it failed (refused, or no answer), or null when it was done. */
export async function failureOf(request: Promise<unknown>): Promise<string | null> {
  try {
    const reason = errorMessageOf(await request);
    return reason === null ? null : readableReason(reason);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
