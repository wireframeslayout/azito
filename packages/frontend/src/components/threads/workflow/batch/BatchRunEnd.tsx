import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteResponse, WorkflowRunProgress } from '@azito/contract';
import { callApiWithStatus } from '../../../../api/contractClient';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { Button } from '../../../ui';
import { Icon } from '../../../ui/Icon';
import type { ActivityHost } from '../../activity/threadActivityContext';
import { useActivityNotices, useSectionRead } from '../../activity/useThreadActivity';
import WorkflowStartDialog from '../WorkflowStartDialog';
import { countItems } from './batchModel';

interface BatchRunEndProps {
  host: ActivityHost;
  run: WorkflowRunProgress;
  isVisible: boolean;
}

/** The pull request a conversation of this run put on the thread: not one of an earlier run, nor one a person added. */
function pullRequestOf(run: WorkflowRunProgress, references: RouteResponse<'GET /api/threads/:id/references'>): string | null {
  const own = new Set(run.steps.flatMap((step) => step.partners.map((partner) => partner.sessionId)));
  const made = references.filter((reference) => reference.kind === 'pull_request'
    && reference.createdBy.kind === 'session' && own.has(reference.createdBy.id));
  const last = made.at(-1);
  return last?.kind === 'pull_request' ? last.target.url : null;
}

/** What a batch that is over came to, and the way on from one that did not finish. */
export default function BatchRunEnd({ host, run, isVisible }: BatchRunEndProps) {
  const { t } = useTranslation('workspace');
  const readOnly = useIsReadOnly();
  const [resuming, setResuming] = useState(false);
  const references = useSectionRead<RouteResponse<'GET /api/threads/:id/references'>>(
    `run-references:${host.threadId}:${run.runId}`,
    isVisible,
    () => callApiWithStatus('GET /api/threads/:id/references', { params: { id: String(host.threadId) } }),
    { poll: false },
  );
  useActivityNotices(host, ['references'], references.request);
  const counts = countItems(run.steps.flatMap((step) => step.items ?? []), run.active);
  const url = references.data ? pullRequestOf(run, references.data) : null;
  const finished = run.status === 'review';
  const thread = host.detail.data;
  return (
    <div className="batch-end">
      <p className="workflow-meta">{t('workflow.batch.result', { done: counts.done, skipped: counts.skipped })}</p>
      {url !== null && (
        <a className="btn btn-sm" href={url} target="_blank" rel="noreferrer">
          <Icon name="external-link" size={14} /> {t('workflow.batch.openPull')}
        </a>
      )}
      {!finished && !readOnly && thread && thread.archivedAt === null && run.workflowName !== null && (
        <Button size="sm" onClick={() => setResuming(true)}>{t('workflow.batch.resume')}</Button>
      )}
      {resuming && thread && run.workflowName !== null && (
        <WorkflowStartDialog thread={thread} open={host.open} place="here" initial={{ workflow: run.workflowName, workspace: 'continue' }}
          onClose={() => setResuming(false)} />
      )}
    </div>
  );
}
