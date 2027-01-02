import { useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { draftHoldOf, handOverDraft, lockDraft, sessionDraftKey, windowDraftKey } from '../transcript/composerDraftStore';
import { clearHandOver, markHandOver } from '../transcript/transcriptDrafts';
import { refusalOf, sessionErrorText, type SessionRefusal } from './sessionErrors';
import { scheduleWarning } from './scheduleWarning';
import { useConfirmStopped } from './useConfirmStopped';
import type { ChatSession } from './sessionTypes';

/** Refusals of these two operations whose next step differs from what the same code means when sending. */
const OWN_WORDING = new Set(['busy', 'background_running', 'waiting_input']);

/**
 * The conversations a "back to chat" pressed on this screen is under way for. Shared: it is pressed at a CLI window's button
 * too, and the conversation's own view is the one to know of it.
 */
const returningIds = new Set<number>();
const returningListeners = new Set<() => void>();
const setReturning = (id: number, returning: boolean) => {
  if (returning) returningIds.add(id);
  else returningIds.delete(id);
  for (const listener of returningListeners) listener();
};
const subscribeReturning = (listener: () => void) => {
  returningListeners.add(listener);
  return () => { returningListeners.delete(listener); };
};

/** "Open in CLI" and "back to chat": only one of the two writes to a conversation at a time. */
export function useHandoff(session: ChatSession, refresh: () => void, onBack?: () => void) {
  const { t } = useTranslation('chat');
  const confirm = useConfirm();
  const { openTerminal } = useCrossProjectNavigation();
  const confirmStopped = useConfirmStopped(session.id);
  const [busy, setBusy] = useState(false);
  const returning = useSyncExternalStore(subscribeReturning, () => returningIds.has(session.id));
  /** Stays until it is closed or something is tried again: each one asks for something to be done. `showCli`: in the CLI window. */
  const [refusal, setRefusal] = useState<{ text: string; processes: string[]; showCli: boolean } | null>(null);
  /**
   * The person has to say which conversation the chat goes on with: `seen` is the one the hub asked about, answered with it so that
   * a change since then is asked again. Where the CLI never said which it is in, only the chat's own can be chosen.
   */
  const [choosing, setChoosing] = useState<{ seen: string | null; canTakeCli: boolean; oldHarness: boolean } | null>(null);
  const seen = useRef<string | null>(null);
  const running = useRef(false);
  const params = { id: String(session.id) };

  const tell = (refused: SessionRefusal) => setRefusal({
    text: refused.code && OWN_WORDING.has(refused.code) ? t(`errors.${refused.code}_cli`) : sessionErrorText(t, refused),
    processes: refused.processes ?? refused.tasks ?? [],
    showCli: refused.code === 'terminal_occupied',
  });

  /** One operation at a time, however often it is pressed. */
  const once = async (operation: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      await operation();
    } catch (err) {
      setRefusal({ text: err instanceof Error ? err.message : String(err), processes: [], showCli: false });
    }
    running.current = false;
    setBusy(false);
    refresh();
  };

  const openCli = () => once(async () => {
    const request = (endSchedules: boolean) => confirmStopped(() => callApiWithStatus('POST /api/sessions/:id/terminal', {
      params, ...(endSchedules && { body: { endSchedules: true } }),
    }));
    let { status, body } = await request(false);
    const asked = refusalOf(body);
    if (asked?.code === 'schedules_active') {
      if (!await confirm({ title: t('cli.open'), message: scheduleWarning(t, 'cli', asked.schedules!), confirmLabel: t('cli.open') })) return;
      ({ status, body } = await request(true));
    }
    if (status !== 200) return tell(refusalOf(body) ?? { error: `HTTP ${status}` });
    openTerminal({ serverName: session.serverName, target: '', windowId: (body as { windowId: number }).windowId }, session.projectId);
  });

  /** The CLI window's chat takes nothing from the check until what is written there has moved, or the hub refused. */
  const goBack = async (conversation?: 'terminal' | 'chat', endSeen?: string): Promise<void> => {
    const cliDraft = session.windowId === null ? null : windowDraftKey(session.windowId);
    const hold = cliDraft === null ? null : draftHoldOf(cliDraft);
    if (hold) return tell({ code: `draft_${hold}`, error: hold });
    const release = cliDraft === null ? null : lockDraft(cliDraft);
    try {
      await askBack(cliDraft, conversation, endSeen);
    } finally {
      release?.();
    }
  };

  /** `endSeen`: the person agreed to end what the hub said is running, and that holds for this one request only. */
  const askBack = async (cliDraft: string | null, conversation?: 'terminal' | 'chat', endSeen?: string): Promise<void> => {
    if (cliDraft !== null) markHandOver(cliDraft);
    const { status, body } = await callApiWithStatus('POST /api/sessions/:id/chat', {
      params, body: { ...(endSeen !== undefined && { end: true, endSeen }), ...(conversation && { conversation, seen: seen.current }) },
    });
    if (status === 200) {
      if (cliDraft !== null) handOverDraft(cliDraft, sessionDraftKey(session.id));
      onBack?.();
      return;
    }
    const refusal = refusalOf(body) ?? { error: `HTTP ${status}` };
    // Refused: what is written there stays the window's.
    if (cliDraft !== null && status < 500) clearHandOver(cliDraft);
    if (refusal.code === 'conversation_changed' || refusal.code === 'conversation_unknown') {
      // Asked about the CLI's conversation again after the chat's own was chosen: it cannot be taken over.
      seen.current = refusal.seen ?? null;
      // The CLI said which conversation it is in but not where that is kept: its hooks are an older harness's.
      const oldHarness = refusal.code === 'conversation_unknown' && refusal.harnessSessionId !== undefined;
      return setChoosing({ seen: seen.current, canTakeCli: refusal.code === 'conversation_changed', oldHarness });
    }
    if (refusal.code !== 'terminal_running' || refusal.running === undefined) return tell(refusal);
    const running = refusal.processes?.length ? `\n${refusal.processes.join('\n')}` : '';
    if (!await confirm({ title: t('cli.endTitle'), message: t('cli.endMessage') + running, confirmLabel: t('cli.endConfirm'), danger: true })) return;
    await goBack(conversation, refusal.running);
  };

  const goingBack = (conversation?: 'terminal' | 'chat') => once(async () => {
    setReturning(session.id, true);
    await goBack(conversation).finally(() => setReturning(session.id, false));
  });

  return {
    serverName: session.serverName,
    busy,
    returning,
    choosing,
    refusal,
    dismiss: () => setRefusal(null),
    openCli,
    backToChat: () => goingBack(),
    choose: (conversation: 'terminal' | 'chat') => { setChoosing(null); return goingBack(conversation); },
    cancelChoice: () => setChoosing(null),
  };
}
