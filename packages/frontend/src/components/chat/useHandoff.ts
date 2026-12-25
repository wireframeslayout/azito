import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { notifyProjectsChanged } from '../../lib/projectsChanged';
import { refusalOf, sessionErrorText, type SessionRefusal } from './sessionErrors';
import { useConfirmStopped } from './useConfirmStopped';
import type { ChatSession } from './sessionTypes';

/** How long a refusal stays: long enough to read what to do. */
const REFUSAL_MS = 12_000;

/** Refusals of these two operations whose next step differs from what the same code means when sending. */
const OWN_WORDING = new Set(['busy', 'background_running', 'waiting_input']);

/** "Open in CLI" and "back to chat": only one of the two writes to a conversation at a time. */
export function useHandoff(session: ChatSession, refresh: () => void, onBack?: () => void) {
  const { t } = useTranslation('chat');
  const confirm = useConfirm();
  const { openTerminal } = useCrossProjectNavigation();
  const confirmStopped = useConfirmStopped(session.id);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  useEffect(() => {
    if (!refusal) return;
    const timer = setTimeout(() => setRefusal(null), REFUSAL_MS);
    return () => clearTimeout(timer);
  }, [refusal]);
  /** The CLI moved to another conversation and the person has to say which one to go on with. */
  const [choosing, setChoosing] = useState(false);
  const running = useRef(false);
  const end = useRef(false);
  const params = { id: String(session.id) };

  const tell = (refused: SessionRefusal) => setRefusal(
    refused.code && OWN_WORDING.has(refused.code) ? t(`errors.${refused.code}_cli`) : sessionErrorText(t, refused),
  );

  /** One operation at a time, however often it is pressed. */
  const once = async (operation: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await operation();
    } catch (err) {
      setRefusal(err instanceof Error ? err.message : String(err));
    }
    running.current = false;
    setBusy(false);
    refresh();
  };

  const openCli = () => once(async () => {
    const { status, body } = await confirmStopped(() => callApiWithStatus('POST /api/sessions/:id/terminal', { params }));
    if (status !== 200) return tell(refusalOf(body) ?? { error: `HTTP ${status}` });
    // The hub added a window to the project: the lists that name it read the project again.
    notifyProjectsChanged();
    openTerminal({ serverName: session.serverName, target: '', windowId: (body as { windowId: number }).windowId }, session.projectId);
  });

  const goBack = async (conversation?: 'terminal' | 'chat'): Promise<void> => {
    const { status, body } = await callApiWithStatus('POST /api/sessions/:id/chat', {
      params, body: { ...(end.current && { end: true }), ...(conversation && { conversation }) },
    });
    // Back: the hub removed the window.
    if (status === 200) {
      notifyProjectsChanged();
      onBack?.();
      return;
    }
    const refusal = refusalOf(body) ?? { error: `HTTP ${status}` };
    if (refusal.code === 'conversation_changed') return setChoosing(true);
    if (refusal.code !== 'terminal_running' || end.current) return tell(refusal);
    if (!await confirm({ title: t('cli.endTitle'), message: t('cli.endMessage'), confirmLabel: t('cli.endConfirm'), danger: true })) return;
    end.current = true;
    await goBack(conversation);
  };

  return {
    busy,
    choosing,
    refusal,
    dismiss: () => setRefusal(null),
    openCli,
    backToChat: () => { end.current = false; return once(() => goBack()); },
    choose: (conversation: 'terminal' | 'chat') => { setChoosing(false); return once(() => goBack(conversation)); },
    cancelChoice: () => setChoosing(false),
  };
}
