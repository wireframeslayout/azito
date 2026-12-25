import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { refusalOf } from './sessionErrors';

type Answer = { status: number; body: unknown };

/**
 * Runs a request that may start the agent. Where the start is refused because a process of an earlier one may be left
 * (`unconfirmed_processes`), only the person can tell: once they have checked, the named starts are confirmed and the same request is
 * made again. The refusal comes before anything is written down, so making it again is safe.
 */
export function useConfirmStopped(sessionId: number) {
  const { t } = useTranslation('chat');
  const confirm = useConfirm();

  return async (request: () => Promise<Answer>): Promise<Answer> => {
    const answer = await request();
    const refusal = refusalOf(answer.body);
    if (refusal?.code !== 'unconfirmed_processes' || !refusal.launches) return answer;
    if (!await confirm({ title: t('confirmStopped.title'), message: t('confirmStopped.message'), confirmLabel: t('confirmStopped.confirm') })) return answer;
    // Whatever this answers (nothing left to confirm, say), the request made again tells how things stand.
    await callApiWithStatus('POST /api/sessions/:id/confirm-stopped', { params: { id: String(sessionId) }, body: { launches: refusal.launches } });
    return request();
  };
}
