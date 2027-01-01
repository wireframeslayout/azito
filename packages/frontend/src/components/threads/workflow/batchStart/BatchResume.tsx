import { useTranslation } from 'react-i18next';
import { Button, Chip, ChoiceButtons, VisibleText } from '../../../ui';
import { pressValue } from '../../../../hooks/usePressGuard';
import type { PreviousChoice } from './batchModel';
import type { BatchItemView } from './useBatchTarget';

interface BatchResumeProps {
  threadId: number;
  resume: NonNullable<BatchItemView['resume']>;
  value: PreviousChoice | undefined;
  /** The batch before had taken it in. */
  wasDone: boolean;
  onChange: (choice: PreviousChoice | undefined) => void;
  onLeaveOut: () => void;
}

/** What is made of a sub-thread's work from before, and what the person may say of it. */
export default function BatchResume({ threadId, resume, value, wasDone, onChange, onLeaveOut }: BatchResumeProps) {
  const { t } = useTranslation('workspace');
  const { verdict, changed, choices, worktree, laterCommits } = resume;
  if (verdict === 'new' && choices.length === 0 && !worktree) return null;
  return (
    <div className="batch-resume">
      <p className="batch-resume-head">
        <Chip tone={verdict === 'choose' ? 'orange' : verdict === 'carry' ? 'accent' : 'default'}>
          {t(`workflow.batchStart.verdict.${wasDone && verdict === 'continue' ? 'redoOnTop' : verdict}`)}
        </Chip>
      </p>
      {changed.length > 0 && (
        <p className="workflow-meta">{changed.map((each) => t(`workflow.batchStart.changed.${each}`)).join(' ')}</p>
      )}
      {worktree && worktree.commits > 0 && verdict !== 'carry' && (
        <p className="workflow-meta">{t('workflow.batchStart.commits', { count: worktree.commits })}</p>
      )}
      {worktree?.otherBase && (
        <p className="workflow-meta"><VisibleText text={t('workflow.batchStart.otherBase', { branch: worktree.baseBranch })} /></p>
      )}
      {laterCommits !== null && laterCommits > 0 && (
        <p className="workflow-meta">{t('workflow.batchStart.later', { count: laterCommits })}</p>
      )}
      <div className="batch-resume-choices">
        {choices.length > 0 && (
          <ChoiceButtons
            ariaLabel={t('workflow.batchStart.choice.label')}
            recommendedLabel=""
            options={choices.map((id) => ({ id, label: t(`workflow.batchStart.choice.${id}`) }))}
            value={value ?? null}
            onChange={(choice) => onChange((choice ?? undefined) as PreviousChoice | undefined)}
            pressValue={(id) => pressValue('previous', String(threadId), id)}
          />
        )}
        <Button size="sm" data-press={pressValue('leave', String(threadId))} onClick={onLeaveOut}>
          {t('workflow.batchStart.choice.leave')}
        </Button>
      </div>
    </div>
  );
}
