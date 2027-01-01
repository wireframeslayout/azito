import type { WorkflowRunPreview } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Notice, VisibleText } from '../../ui';

/**
 * The branch the PR is opened against. One that is not the branch the work starts from, or the repository's default where
 * that branch cannot take a PR, is said so that it is not missed.
 */
export default function PrTarget({ target }: { target: Pick<WorkflowRunPreview['target'], 'baseBranch' | 'targetBranch'> }) {
  const { t } = useTranslation('workspace');
  const { baseBranch, targetBranch } = target;
  if (baseBranch !== null && targetBranch === baseBranch.replace(/^(?:refs\/heads\/|heads\/|origin\/)/, '')) {
    return <p className="workflow-meta"><VisibleText text={t('workflow.start.prTarget.same', { branch: targetBranch })} /></p>;
  }
  const said = targetBranch === null
    ? t('workflow.start.prTarget.defaultBranch')
    : t('workflow.start.prTarget.other', { branch: targetBranch, base: baseBranch });
  return <Notice tone="warning"><VisibleText text={said} /></Notice>;
}
