// The confirmations and to-dos that are over: when, what was answered, and whether that reached who asked.

import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import { useHeldStill } from '../../hooks/useHeldStill';
import { useKeptPlaces } from '../../hooks/useKeptPlaces';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { pressValue, usePressGuard } from '../../hooks/usePressGuard';
import { hubTime } from '../../lib/hubTime';
import { formatDateTime } from '../storage/entryText';
import { useSectionRead } from '../threads/activity/useThreadActivity';
import { Button, EmptyState, Notice, Spinner, VisibleText } from '../ui';
import { closedStatus, type ClosedAction } from './closedText';
import { useConversationRef } from './detail/useConversationRef';

/** As many as the hub gives. */
const CLOSED_LIMIT = 100;

function OpenConversation({ rowKey, sessionId, visible }: { rowKey: string; sessionId: number; visible: boolean }) {
  const { t } = useTranslation('workspace');
  const { openChat } = useCrossProjectNavigation();
  const conversation = useConversationRef(sessionId, visible);
  if (conversation === null) return null;
  if (conversation === 'failed') return <span>{t('actions.detail.conversationUnread')}</span>;
  return (
    <Button size="sm" data-press={pressValue('conversation', rowKey, sessionId)} onClick={() => openChat(conversation.projectId, conversation.id, conversation.title)}>
      {t('actions.closed.openConversation', { number: conversation.number })}
    </Button>
  );
}

function answerText(t: (key: string, values?: Record<string, unknown>) => string, { answer, options, withdrawnReason }: ClosedAction): { head: string; words: string | null } {
  if (!answer) return { head: t('actions.closed.withdrawn'), words: withdrawnReason };
  const words = answer.comment ?? null;
  if (answer.action === 'done') return { head: t('actions.choice.done'), words };
  if (answer.action === 'comment') return { head: t('actions.commentOnly'), words };
  return { head: options.find((option) => option.id === answer.optionId)?.label ?? t('actions.answerUnknown'), words };
}

function ClosedRow({ action, visible }: { action: ClosedAction; visible: boolean }) {
  const { t, i18n } = useTranslation('workspace');
  const status = closedStatus(action);
  const { head, words } = answerText(t, action);
  const at = hubTime(action.answeredAt ?? action.updatedAt);
  return (
    <li className="action-closed-row">
      <p className="action-closed-title">
        <span className="action-closed-kind">{t(`actions.closed.kind.${action.kind}`)}</span>
        <VisibleText text={action.title} />
      </p>
      <p className="action-meta-line">
        <span>#{action.threadId}</span>
        <time dateTime={at}>{formatDateTime(at, i18n.language)}</time>
      </p>
      <p className="action-closed-answer">
        <VisibleText text={head} />
        {words && <span className="action-closed-words"><VisibleText text={words} /></span>}
      </p>
      {status !== 'withdrawn' && (
        <p className="action-closed-status" data-status={status.split('.')[0]}>
          <span>{t(`actions.closed.status.${status}`)}</span>
          {status === 'unknown' && action.sessionId !== null && <OpenConversation rowKey={String(action.id)} sessionId={action.sessionId} visible={visible} />}
        </p>
      )}
    </li>
  );
}

export default function ClosedActions({ threadId, visible }: { threadId?: number; visible: boolean }) {
  const { t } = useTranslation('workspace');
  const headingId = useId();
  const { data, error, request, refresh } = useSectionRead<ClosedAction[]>(
    `actions-closed:${threadId ?? 'all'}`,
    visible,
    () => callApiWithStatus('GET /api/actions', { query: { state: 'closed', ...(threadId !== undefined && { threadId: String(threadId) }) } }),
    { poll: false },
  );
  useNotificationChannel({ onActionUpdated: request });
  const { still, handlers } = useHeldStill();
  // A row may have moved, or its button been replaced, when the click comes: it is not taken then.
  const guard = usePressGuard(() => {});
  const groups = useMemo(() => [{ id: 'closed', rows: (data ?? []).map((action) => ({ key: String(action.id), gone: false, action })) }], [data]);
  const shown = useKeptPlaces(groups, still, String(threadId))[0]?.rows ?? [];

  let body;
  if (data === null) {
    body = error
      ? <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => void refresh()}>{t('actions.retry')}</Button>}>{t('actions.closed.failed', { reason: error.error })}</Notice>
      : <p className="action-meta-line" role="status"><Spinner /> {t('actions.loading')}</p>;
  } else if (shown.length === 0) {
    body = <EmptyState title={t('actions.closed.empty')} />;
  } else {
    body = <ul aria-labelledby={headingId}>{shown.map((row) => <ClosedRow key={row.key} action={row.action} visible={visible} />)}</ul>;
  }
  return (
    <div className="action-closed" {...guard.handlers}>
      <div className="action-closed-scroll" {...handlers}>
        <h3 id={headingId}>{t('actions.closed.heading')}</h3>
        <p className="action-meta-line">{t('actions.closed.about', { limit: CLOSED_LIMIT })}</p>
        {data !== null && error && (
          <Notice tone="warning" sub={error.error} action={<Button size="sm" onClick={() => void refresh()}>{t('actions.retry')}</Button>}>{t('actions.notice.stale')}</Notice>
        )}
        {body}
      </div>
    </div>
  );
}
