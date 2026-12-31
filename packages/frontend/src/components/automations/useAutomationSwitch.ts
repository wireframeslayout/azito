import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomationView } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { useToast } from '../../hooks/useToast';
import { refusalOf } from '../chat/sessionErrors';
import { refusalText } from './refusalText';
import type { ThreadAutomation } from './useThreadAutomation';

export interface RunningChoice {
  purpose: 'disable' | 'delete';
  count: number;
}

/** Turning off and deleting: what is asked about the runs at work, and what is shown meanwhile. */
export function useAutomationSwitch({ reload, set }: ThreadAutomation, onDeleted: () => void) {
  const { t } = useTranslation('automations');
  const confirm = useConfirm();
  const { showToast } = useToast();
  /** Off is shown from the press on, before the hub has answered. */
  const [turningOff, setTurningOff] = useState<number | null>(null);
  const [running, setRunning] = useState<(RunningChoice & { id: number }) | null>(null);
  const [deleting, setDeleting] = useState(false);

  const failed = (body: unknown, status: number) => {
    const refusal = refusalOf(body);
    return refusalText(t, refusal?.code, refusal?.error ?? `HTTP ${status}`);
  };
  const unsure = () => showToast(t('bar.noAnswer'), { error: true });

  const disable = async (id: number, choice: 'keep' | 'stop'): Promise<boolean> => {
    const answer = await callApiWithStatus('POST /api/automations/:id/disable', { params: { id: String(id) }, body: { running: choice } });
    if (answer.status === 200) {
      set(answer.body as AutomationView);
      return true;
    }
    // It is off all the same; only a run has not been seen to have stopped.
    const stillRunning = refusalOf(answer.body)?.code === 'steps_still_running';
    showToast(stillRunning ? t('bar.stillStopping') : failed(answer.body, answer.status), { error: true });
    reload();
    return false;
  };

  const turnOff = async (id: number) => {
    setTurningOff(id);
    try {
      if (!await disable(id, 'keep')) return;
      const answer = await callApiWithStatus('GET /api/automations/:id/fires', { params: { id: String(id) }, query: { limit: '100' } });
      if (answer.status !== 200) return showToast(t('bar.runsUnknown'), { error: true });
      const count = (answer.body as { fires: { state: string }[] }).fires.filter((fire) => fire.state === 'started').length;
      if (count > 0) setRunning({ purpose: 'disable', count, id });
    } catch {
      unsure();
      reload();
    } finally {
      setTurningOff(null);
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
    else if (choice === 'stop') void disable(asked.id, 'stop').catch(unsure);
  };

  return {
    turningOff: turningOff !== null, deleting, running,
    turnOff, askDelete, answer, cancel: () => setRunning(null),
  };
}
