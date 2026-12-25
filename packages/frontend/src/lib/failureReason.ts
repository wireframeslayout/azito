import i18n from 'i18next';
import { errorMessageOf } from './apiResult';
import { muxKindReason } from './muxKindChoice';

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

/** `mux_driver_unavailable` and `mux_kind_unavailable` carry which mux and why; anything this UI cannot tell names no cause. */
function muxUnavailableText(body: unknown): string | null {
  const { error, kind, reason } = (body ?? {}) as { error?: unknown; kind?: unknown; reason?: unknown };
  if (!i18n.isInitialized || (error !== 'mux_driver_unavailable' && error !== 'mux_kind_unavailable') || (kind !== 'tmux' && kind !== 'misao') || typeof reason !== 'string') return null;
  const why = kind === 'tmux' && reason === 'not_installed' ? 'tmuxMissing' : muxKindReason(kind, reason);
  return why === 'unavailable' ? i18n.t('common:errors.muxKindUnavailable', { kind }) : i18n.t(`workspace:muxKind.reason.${why}`);
}

/** Waits for a change sent with `api()` and returns why it failed (refused, or no answer), or null when it was done. */
export async function failureOf(request: Promise<unknown>): Promise<string | null> {
  try {
    const body = await request;
    const reason = errorMessageOf(body);
    return reason === null ? null : muxUnavailableText(body) ?? readableReason(reason);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
