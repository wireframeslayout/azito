import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import type { Pending } from './pendingMessages';
import type { SessionDetail } from './sessionTypes';

export interface StopSchedules {
  /** The request is on its way or being worked on. */
  asked: boolean;
  /** Nothing can be sent to the conversation now. */
  disabled: boolean;
  stop: () => Promise<void>;
}

/**
 * "Stop all": there is no way to cancel a schedule from outside, so the agent is asked in an ordinary message. What is
 * scheduled leaves the list only as the agent cancels it.
 */
export function useStopSchedules(detail: SessionDetail, pending: Pending, disabled: boolean, send: (text: string) => Promise<void>): StopSchedules {
  const { t } = useTranslation('chat');
  const confirm = useConfirm();
  const message = t('schedules.stopMessage');
  // Read off the messages, not kept here: it holds after a reload, and ends with the answer.
  const asked = detail.turns.some((turn) => (turn.state === 'accepted' || turn.state === 'running') && turn.text === message)
    || pending.queued.some((queued) => queued.text === message)
    || pending.entries.some((entry) => entry.blocks.some((block) => block.kind === 'text' && block.text === message));

  const stop = async () => {
    if (!await confirm({ title: t('schedules.stopTitle'), message: t('schedules.stopConfirm'), confirmLabel: t('schedules.stopAll'), danger: true })) return;
    await send(message);
  };

  return { asked, disabled, stop };
}
