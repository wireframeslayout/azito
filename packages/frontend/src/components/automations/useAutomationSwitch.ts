import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomationView } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { useToast } from '../../hooks/useToast';
import { refusalOf } from '../chat/sessionErrors';
import { refusalText } from './refusalText';
import type { ThreadAutomation } from './useThreadAutomation';

/** After this long without an answer, whether it is off cannot be told. */
export const TURN_OFF_WAIT_MS = 10_000;

export interface RunningChoice {
  purpose: 'disable' | 'delete';
  count: number;
}

/** Turning off and deleting: what is asked about the runs at work, and what is shown meanwhile. */
export function useAutomationSwitch({ automation, reload, readSeq, set }: ThreadAutomation, onDeleted: () => void) {
  const { t } = useTranslation('automations');
  const confirm = useConfirm();
  const { showToast } = useToast();
  /** A turning off that has no answer yet; `seq`: once given up on, the read that says how it stands. */
  const [off, setOff] = useState<{ sending: true } | { sending: false; seq: number } | null>(null);
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(waiting.current), []);
  // Read as off after giving up: that is settled, whatever it is turned to later.
  const settled = off?.sending === false && readSeq >= off.seq && !!automation && !automation.enabled;
  useEffect(() => {
    if (settled) setOff(null);
  }, [settled]);
  const [running, setRunning] = useState<(RunningChoice & { id: number }) | null>(null);
  const [deleting, setDeleting] = useState(false);

  const failed = (body: unknown, status: number) => {
    const refusal = refusalOf(body);
    return refusalText(t, refusal?.code, refusal?.error ?? `HTTP ${status}`);
  };
  const unsure = () => showToast(t('bar.noAnswer'), { error: true });

  const giveUp = () => {
    clearTimeout(waiting.current);
    setOff({ sending: false, seq: reload() });
  };

  /** False where no answer says how it stands. */
  const disable = async (id: number, choice: 'keep' | 'stop'): Promise<boolean> => {
    try {
      const answer = await callApiWithStatus('POST /api/automations/:id/disable', { params: { id: String(id) }, body: { running: choice } });
      if (answer.status === 200) {
        const view = answer.body as AutomationView & { running: number };
        set(view);
        if (choice === 'keep' && view.running > 0) setRunning({ purpose: 'disable', count: view.running, id });
        return true;
      }
      const refusal = refusalOf(answer.body);
      // It is off all the same; only a run has not been seen to have stopped.
      if (refusal?.code === 'steps_still_running') showToast(t('bar.stillStopping'), { error: true });
      else if (answer.status < 500) showToast(failed(answer.body, answer.status), { error: true });
      else return false;
      reload();
      return true;
    } catch {
      return false;
    }
  };

  const turnOff = async (id: number) => {
    clearTimeout(waiting.current);
    setOff({ sending: true });
    waiting.current = setTimeout(giveUp, TURN_OFF_WAIT_MS);
    // An answer that comes late is still the answer.
    if (await disable(id, 'keep')) {
      clearTimeout(waiting.current);
      setOff(null);
    } else {
      giveUp();
    }
  };

  const remove = async (id: number, choice?: 'keep' | 'stop') => {
    setDeleting(true);
    try {
      const answer = await callApiWithStatus('DELETE /api/automations/:id', { params: { id: String(id) }, query: choice ? { running: choice } : {} });
      if (answer.status === 200) {
        showToast(t('bar.deleted'));
        onDeleted();
        reload();
        return;
      }
      const body = answer.body as { code?: string; fires?: unknown[] };
      if (body.code === 'automation_has_running') {
        setRunning({ purpose: 'delete', count: body.fires!.length, id });
        return;
      }
      showToast(body.code === 'steps_still_running' ? t('bar.notDeletedStillStopping') : failed(answer.body, answer.status), { error: true });
      reload();
    } catch {
      unsure();
      reload();
    } finally {
      setDeleting(false);
    }
  };

  const askDelete = async (automation: AutomationView) => {
    const yes = await confirm({
      title: t('bar.deleteTitle', { name: automation.name }), message: t('bar.deleteMessage'), confirmLabel: t('bar.delete'), danger: true,
    });
    if (yes) await remove(automation.id);
  };

  const answer = (choice: 'keep' | 'stop') => {
    const asked = running!;
    setRunning(null);
    if (asked.purpose === 'delete') void remove(asked.id, choice);
    // Keeping them is what turning off has done already.
    else if (choice === 'stop') void disable(asked.id, 'stop').then((known) => { if (!known) unsure(); });
  };

  return {
    sending: off?.sending === true, unsure: off?.sending === false && !settled, deleting, running,
    turnOff, askDelete, answer, cancel: () => setRunning(null),
  };
}
