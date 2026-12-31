import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { AutomationFireView } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { useLoaded } from '../../hooks/useLoaded';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { useOpenThread } from '../frame/next/useOpenThread';
import { Button, EmptyState } from '../ui';
import { AUTOMATION_RELOAD_MS } from './useThreadAutomation';
import './automations.css';

/** In place of the conversations of an automation's thread: how its last run stands, and the way to it. */
export default function LastRun({ automationId, threadId }: { automationId: number; threadId: number }) {
  const { t } = useTranslation(['automations', 'workspace']);
  const openThread = useOpenThread();
  const { data, error, refresh } = useLoaded<{ fires: AutomationFireView[] }>(`last-run:${automationId}`,
    () => callApiWithStatus('GET /api/automations/:id/fires', { params: { id: String(automationId) }, query: { limit: '1' } }));
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reload = () => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      refresh();
    }, AUTOMATION_RELOAD_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useNotificationChannel({ onThreadUpdated: (id) => { if (id === threadId) reload(); }, onConnected: reload });

  const fire = data?.fires[0];
  if (!data && error) {
    return (
      <p className="automation-last-run" role="alert">
        <span>{t('lastRun.unread')}</span>
        <Button size="sm" onClick={() => refresh()}>{t('retry')}</Button>
      </p>
    );
  }
  if (!fire) return data ? <EmptyState title={t('workspace:thread.noConversations')} /> : null;
  const state = fire.state === 'ended' && fire.outcome === 'stopped' ? 'stopped' : fire.state;
  return (
    <p className="automation-last-run">
      <span>{t('lastRun.line', { number: fire.number, state: t(`lastRun.state.${state}`) })}</span>
      {fire.childThreadId !== null && (
        <Button size="sm" onClick={() => openThread({ threadId: fire.childThreadId!, focus: true })}>{t('lastRun.open')}</Button>
      )}
    </p>
  );
}
