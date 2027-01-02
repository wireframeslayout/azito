import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, FormInput, VisibleText } from '../../ui';
import SessionAllowance from './SessionAllowance';
import RequestStatus from './RequestStatus';
import ToolInput from './ToolInput';
import { requestStatusKey, useRequestAnswer } from './useRequestAnswer';
import type { SessionRequest } from '../sessionTypes';

interface PermissionRequestCardProps {
  sessionId: number;
  request: SessionRequest;
  input: Record<string, unknown> | null;
  onSettled: () => void;
}

export default function PermissionRequestCard({ sessionId, request, input, onSettled }: PermissionRequestCardProps) {
  const { t } = useTranslation('chat');
  const { state, send } = useRequestAnswer(sessionId, request.id, onSettled);
  const [message, setMessage] = useState('');
  const titleId = useId();
  const allowanceId = useId();
  // Offered only with what it would allow beside it.
  const allowance = request.canAllowForSession ? request.sessionAllowance : null;
  const locked = requestStatusKey(request, state) !== null;

  return (
    <section className="chat-request" aria-labelledby={titleId} data-request-card={locked ? undefined : true}>
      <div className="sr-only" role="status" aria-live="polite">{locked ? '' : t('request.announcePermission', { tool: request.tool })}</div>
      <h3 id={titleId}><VisibleText text={t('request.permission', { tool: request.tool })} oneLine /></h3>
      {input && <ToolInput tool={request.tool} input={input} />}
      {!locked && (
        <>
          <FormInput aria-label={t('request.reason')} placeholder={t('request.reason')} value={message} maxLength={2000} onChange={(e) => setMessage(e.target.value)} />
          {allowance && <SessionAllowance id={allowanceId} items={allowance} />}
          <div className="chat-request-actions">
            <Button variant="primary" size="sm" onClick={() => void send({ action: 'allow', scope: 'once' })}>{t('request.allowOnce')}</Button>
            {allowance && <Button size="sm" aria-describedby={allowanceId} onClick={() => void send({ action: 'allow', scope: 'session' })}>{t('request.allowSession')}</Button>}
            <Button size="sm" onClick={() => { const reason = message.trim(); void send({ action: 'deny', ...(reason && { message: reason }) }); }}>{t('request.deny')}</Button>
          </div>
        </>
      )}
      <RequestStatus request={request} state={state} />
    </section>
  );
}
