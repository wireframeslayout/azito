import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowRunProgress } from '@azito/contract';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { Button } from '../../../ui';
import { Icon } from '../../../ui/Icon';
import type { ActivityHost } from '../../activity/threadActivityContext';
import WorkflowStartDialog from '../WorkflowStartDialog';
import { countItems } from './batchModel';

interface BatchRunEndProps {
  host: ActivityHost;
  run: WorkflowRunProgress;
  /** The run that went on from this one in its worktree; null while none has. */
  resumedBy: number | null;
  onSelectRun: (runId: number) => void;
}

/** What a batch that is over came to, and the way on from one that did not finish. */
export default function BatchRunEnd({ host, run, resumedBy, onSelectRun }: BatchRunEndProps) {
  const { t } = useTranslation('workspace');
  const readOnly = useIsReadOnly();
  const [resuming, setResuming] = useState(false);
  const counts = countItems(run.steps.flatMap((step) => step.items ?? []), run.active);
  // What was skipped can be gone on with, as what did not finish can.
  const allIn = run.status === 'review' && counts.skipped === 0 && !run.nothingMerged;
  const thread = host.detail.data;
  return (
    <div className="batch-end">
      <p className="workflow-meta">{t('workflow.batch.result', { done: counts.done, skipped: counts.skipped })}</p>
      {run.nothingMerged && <p className="workflow-meta">{t('workflow.batch.nothingMerged')}</p>}
      {run.prUrl !== null && (
        <a className="btn btn-sm" href={run.prUrl} target="_blank" rel="noreferrer">
          <Icon name="external-link" size={14} /> {t('workflow.batch.openPull')}
        </a>
      )}
      {!allIn && resumedBy !== null && (
        <Button size="sm" onClick={() => onSelectRun(resumedBy)}>{t('workflow.batch.openResumed')}</Button>
      )}
      {!allIn && resumedBy === null && !readOnly && thread && thread.archivedAt === null && run.workflowName !== null && (
        <Button size="sm" onClick={() => setResuming(true)}>{t('workflow.batch.resume')}</Button>
      )}
      {resuming && thread && run.workflowName !== null && (
        <WorkflowStartDialog thread={thread} open={host.open} place="here" onClose={() => setResuming(false)}
          initial={{
            workflow: run.workflowName, workspace: 'continue', request: run.request || undefined, profile: run.defaultProfile ?? undefined,
            items: run.steps.flatMap((step) => step.items ?? []),
          }} />
      )}
    </div>
  );
}
