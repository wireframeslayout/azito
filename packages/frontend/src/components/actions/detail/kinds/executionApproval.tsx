import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import ExecutionApprovalContent from '../../../task/ExecutionApprovalContent';
import { Button, Notice } from '../../../ui';
import RadioChoices from '../RadioChoices';
import SourceText from '../SourceText';
import { defineKind, type DetailProps } from '../kindTypes';

type ApprovalView = RouteResponse<'GET /api/tasks/:id/execution-approval'> & { pendingFollowUpBody: string | null };
/** What the hub answers where what would run cannot be put together: it can still be denied. */
type Detail = ApprovalView | { error: string; code: string };
type ApprovalDraft = { action: 'approve'; fingerprint: string } | { action: 'deny' };

function Content({ detail, retry }: DetailProps<Detail, ApprovalDraft>) {
  const { t } = useTranslation('workspace');
  const { t: tt } = useTranslation('tasks');
  if ('error' in detail) {
    return <Notice tone="danger" role="alert" action={<Button size="sm" onClick={retry}>{t('actions.retry')}</Button>}>{detail.error}</Notice>;
  }
  return (
    <>
      <p className="action-meta-line">{tt('executionApproval.whyRequired')}</p>
      <ExecutionApprovalContent data={detail} followUpBody={detail.pendingFollowUpBody} />
      <SourceText text={[detail.title, detail.description, detail.pendingFollowUpBody].filter((text) => text !== null).join('\n\n')} />
    </>
  );
}

function Answer({ detail, draft, setDraft, press, disabled, missing }: DetailProps<Detail, ApprovalDraft>) {
  const { t } = useTranslation('workspace');
  const { t: tt } = useTranslation('tasks');
  // A choice made on another fingerprint is not shown as made.
  const value = draft?.action === 'approve' && ('error' in detail || draft.fingerprint !== detail.fingerprint) ? null : draft?.action ?? null;
  return (
    <RadioChoices
      ariaLabel={t('actions.choices')}
      press={press}
      choices={[
        ...('error' in detail ? [] : [{ value: 'approve', label: tt('executionApproval.approve') }]),
        { value: 'deny', label: tt('executionApproval.deny') },
      ]}
      value={value}
      onSelect={(action) => setDraft(action === 'approve' && !('error' in detail) ? { action: 'approve', fingerprint: detail.fingerprint } : { action: 'deny' })}
      disabled={disabled}
      answerMissing={missing === 'choose' || missing === 'reselect'}
    />
  );
}

export const executionApprovalKind = defineKind<Detail, ApprovalDraft>({
  Content,
  Answer,
  missing: (detail, draft) => {
    if (!draft) return 'choose';
    return draft.action === 'approve' && ('error' in detail || draft.fingerprint !== detail.fingerprint) ? 'reselect' : null;
  },
  contentOf: (detail): Record<string, string> => ('error' in detail ? { error: detail.code } : {
    title: detail.title,
    description: detail.description ?? '',
    execution: JSON.stringify([detail.execution, detail.pendingOperation, detail.inputPolicy, detail.allowDegradedReason]),
    secretNames: JSON.stringify(detail.secretNames),
    followUp: JSON.stringify([detail.pendingFollowUpBody, detail.pendingFollowUpPhases]),
    fingerprint: detail.fingerprint,
  }),
});
