import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useToast } from '../../hooks/useToast';
import { randomUuid } from '../../lib/uuid';
import { refusalOf, sessionErrorText } from './sessionErrors';
import { useConfirmStopped } from './useConfirmStopped';

/** Stopping, deciding about a cut-off message, and archiving. A refusal is told as it is. */
export function useSessionControls(sessionId: number, refresh: () => void) {
  const { t } = useTranslation('chat');
  const { showToast } = useToast();
  const confirmStopped = useConfirmStopped(sessionId);
  const [busy, setBusy] = useState(false);
  const params = { id: String(sessionId) };

  const run = async (request: () => Promise<{ status: number; body: unknown }>): Promise<string | null> => {
    setBusy(true);
    let refused: string | null;
    try {
      const { status, body } = await request();
      refused = status < 300 ? null : sessionErrorText(t, refusalOf(body) ?? { error: `HTTP ${status}` });
    } catch (err) {
      refused = err instanceof Error ? err.message : String(err);
    }
    setBusy(false);
    refresh();
    return refused;
  };
  const told = async (request: () => Promise<{ status: number; body: unknown }>): Promise<boolean> => {
    const refused = await run(request);
    if (refused) showToast(refused, { error: true });
    return refused === null;
  };

  // StopButton shows the reason itself, so it is returned rather than toasted.
  const interrupt = useCallback(() => run(() => callApiWithStatus('POST /api/sessions/:id/interrupt', { params: { id: String(sessionId) } })), [sessionId]);

  return {
    busy,
    interrupt,
    stopBackground: (taskId: string) => told(() => callApiWithStatus('POST /api/sessions/:id/background/stop', { params, body: { taskId } })),
    resolve: (turnId: number, action: 'continue' | 'end') => {
      // Made once: asked again, it is the same message.
      const body = action === 'end' ? { action } : { action, id: randomUuid() };
      return told(() => confirmStopped(() => callApiWithStatus('POST /api/sessions/:id/turns/:turnId/resolve', {
        params: { id: String(sessionId), turnId: String(turnId) }, body,
      })));
    },
    archive: () => told(() => callApiWithStatus('POST /api/sessions/:id/archive', { params })),
  };
}
