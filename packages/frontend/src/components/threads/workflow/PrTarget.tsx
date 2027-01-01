import type { WorkflowRunPreview } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Notice, VisibleText } from '../../ui';

/**
 * The branch the PR is opened against. One that is not the branch the work starts from, or the repository's default where
 * that branch cannot take a PR, is said so that it is not missed. Of a run that goes on in a worktree, a PR that is open
 * already is used as it is, wherever it goes.
 */
export default function PrTarget({ target }: {
  target: Pick<WorkflowRunPreview['target'], 'baseBranch' | 'targetBranch' | 'continues'>;
}) {
  const { t } = useTranslation('workspace');
  const { baseBranch, targetBranch, continues } = target;
  const same = baseBranch !== null && targetBranch === baseBranch.replace(/^(?:refs\/heads\/|heads\/|origin\/)/, '');
  const said = same ? t('workflow.start.prTarget.same', { branch: targetBranch })
    : targetBranch === null ? t('workflow.start.prTarget.defaultBranch')
      : t('workflow.start.prTarget.other', { branch: targetBranch, base: baseBranch });
  return (
    <>
      {same
        ? <p className="workflow-meta"><VisibleText text={said} /></p>
        : <Notice tone="warning"><VisibleText text={said} /></Notice>}
      {continues && (
        <p className="workflow-meta">{t(continues.hasPullRequest ? 'workflow.start.prTarget.previous' : 'workflow.start.prTarget.ifOpen')}</p>
      )}
    </>
  );
}
