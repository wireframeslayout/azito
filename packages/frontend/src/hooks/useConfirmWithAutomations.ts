import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../api/contractClient';
import { isOutOfReach } from '../api/readScope';
import { useConfirm, type ConfirmOptions } from './useConfirm';

/** How long the dialog says it is still looking. */
export const AUTOMATIONS_TIMEOUT_MS = 3_000;

/** What the thing to be confirmed takes with it: a thread put away turns its automation off, a deletion removes them. */
export type AutomationsAffected =
  | { effect: 'off'; threadId: number }
  | { effect: 'deleted'; threadId: number }
  | { effect: 'deleted'; projectId: number };

async function readNames(affected: AutomationsAffected, signal: AbortSignal): Promise<string[] | 'unknown'> {
  const query = 'threadId' in affected ? { threadId: String(affected.threadId) } : { projectId: String(affected.projectId) };
  try {
    const answer = await callApiWithStatus('GET /api/automations', { query }, { signal });
    if (answer.status !== 200) return 'unknown';
    const { automations } = answer.body as { automations: { name: string }[] };
    return automations.map((automation) => automation.name);
  } catch {
    // The person decides: what is done to an automation is done by the hub whether or not it could be named here.
    return 'unknown';
  }
}

/** The names, or `unknown` when there is no answer in time. */
async function automationNames(affected: AutomationsAffected): Promise<string[] | 'unknown'> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'unknown'>((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve('unknown');
    }, AUTOMATIONS_TIMEOUT_MS);
  });
  try {
    return await Promise.race([readNames(affected, stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `useConfirm` for something that takes automations with it. The dialog opens at once and says it is looking, then which
 * they are, or that it could not be told; the person can answer at any time.
 */
export function useConfirmWithAutomations(): (options: ConfirmOptions & { message: string }, affected: AutomationsAffected) => Promise<boolean> {
  const confirm = useConfirm();
  const { t } = useTranslation('common');
  const asking = useRef(false);

  return useCallback(async (options, affected) => {
    // A second press before the dialog is on screen would queue a second one.
    if (asking.current) return false;
    asking.current = true;
    const withNotice = (notice: string | null) => [options.message, notice].filter(Boolean).join('\n\n');
    // A `read` device is not asked for them: it can do none of this.
    const asked = isOutOfReach('GET', '/automations') ? options : {
      ...options,
      message: withNotice(t('automationNotice.checking')),
      later: automationNames(affected).then((names) => withNotice(
        names === 'unknown' ? t('automationNotice.unknown')
          : names.length === 0 ? null
            : t(`automationNotice.${affected.effect}`, { names: names.join('\n') }),
      )),
    };
    const answer = await confirm(asked);
    asking.current = false;
    return answer;
  }, [confirm, t]);
}
