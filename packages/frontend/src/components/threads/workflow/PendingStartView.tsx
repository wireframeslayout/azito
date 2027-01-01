import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import FormField from '../../FormField';
import { FormTextarea, Notice, VisibleText } from '../../ui';
import type { PendingStart } from './useWorkflowStart';

interface PendingStartViewProps {
  pending: PendingStart;
  sending: boolean;
  workflowLabel: string;
  profileLabel: string;
}

/**
 * What was sent and has had no answer. It stands in place of the form, so that nothing else can be written for what sending
 * again would send; the buttons under it say what can be done.
 */
export default function PendingStartView({ pending: { body }, sending, workflowLabel, profileLabel }: PendingStartViewProps) {
  const { t } = useTranslation('workspace');
  const requestId = useId();
  const said = useRef<HTMLDivElement>(null);
  // It may be far from where the person was: taken to, with the keyboard.
  useEffect(() => {
    if (!sending) said.current?.focus();
  }, [sending]);
  const values: [string, string | undefined][] = [
    ['workflow', workflowLabel],
    ['profile', profileLabel],
    ['server', body.serverName],
    ['baseBranch', body.baseBranch],
    ['workBranch', body.workBranch],
    ['workspace', t(`workflow.start.${body.workspace}`)],
    ['items', body.items && t('workflow.batchStart.summary.countValue', { count: body.items.length })],
    ['parallel', body.maxParallel?.toString()],
  ];
  return (
    <div className="workflow-form">
      <dl className="workflow-sent">
        {values.filter(([, value]) => value !== undefined).map(([name, value]) => (
          <div key={name}>
            <dt>{t(`workflow.start.${name}`)}</dt>
            <dd><VisibleText text={value!} /></dd>
          </div>
        ))}
      </dl>
      <FormField label={t('workflow.start.request')} htmlFor={requestId}>
        <FormTextarea id={requestId} rows={5} value={body.request} readOnly />
      </FormField>
      <div ref={said} tabIndex={-1} className="workflow-said">
        <Notice tone="warning" role="alert">{t(sending ? 'workflow.start.waiting' : 'workflow.start.unanswered')}</Notice>
      </div>
    </div>
  );
}
