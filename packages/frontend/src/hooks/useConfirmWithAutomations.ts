import { useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../api/contractClient';
import { isOutOfReach } from '../api/readScope';
import { useConfirm, type ConfirmOptions } from './useConfirm';

const READ_TIMEOUT_MS = 10_000;

/** What the thing to be confirmed takes with it: a thread put away turns its automation off, a deletion removes them. */
export type AutomationsAffected =
  | { effect: 'off'; threadId: number }
  | { effect: 'deleted'; threadId: number }
  | { effect: 'deleted'; projectId: number };

/** Null: there is none to name. A `read` device is not asked for them: it can do none of this. */
async function automationNames(affected: AutomationsAffected): Promise<string[] | 'unknown' | null> {
  if (isOutOfReach('GET', '/automations')) return null;
  const query = 'threadId' in affected ? { threadId: String(affected.threadId) } : { projectId: String(affected.projectId) };
  try {
    const answer = await callApiWithStatus('GET /api/automations', { query }, { signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
    if (answer.status !== 200) return 'unknown';
    const { automations } = answer.body as { automations: { name: string }[] };
    return automations.length > 0 ? automations.map((automation) => automation.name) : null;
  } catch {
    // The person decides: what is done to an automation is done by the hub whether or not it could be named here.
    return 'unknown';
  }
}

/** `useConfirm` for something that takes automations with it: the dialog says which, or that it could not be told. */
export function useConfirmWithAutomations(): (options: ConfirmOptions, affected: AutomationsAffected) => Promise<boolean> {
  const confirm = useConfirm();
  const { t } = useTranslation('common');
  const reading = useRef(false);

  return useCallback(async (options, affected) => {
    // A second press while the first is being read would queue a second dialog.
    if (reading.current) return false;
    reading.current = true;
    const names = await automationNames(affected);
    reading.current = false;
    const notice = names === null ? null
      : names === 'unknown' ? t('automationNotice.unknown')
        : t(`automationNotice.${affected.effect}`, { names: names.join('\n') });
    return confirm({ ...options, message: [options.message, notice].filter(Boolean).join('\n\n') });
  }, [confirm, t]);
}
