import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowRunPreview } from '@azito/contract';
import { VisibleText } from '../../ui';

export type WorkspaceMode = 'new' | 'continue';

interface WorkspaceChoiceProps {
  previous: NonNullable<WorkflowRunPreview['previousWorktree']>;
  /** Of the worktree that would be gone on in; null until `continue` has been read. */
  uncommittedFiles: number | null;
  value: WorkspaceMode | undefined;
  onChange: (mode: WorkspaceMode) => void;
}

/** Where the run works, when an earlier one has left a worktree. Neither is chosen for the person. */
export default function WorkspaceChoice({ previous, uncommittedFiles, value, onChange }: WorkspaceChoiceProps) {
  const { t } = useTranslation('workspace');
  const name = useId();
  return (
    <fieldset className="workflow-workspace">
      <legend>{t('workflow.start.workspace')}</legend>
      {(['continue', 'new'] as const).map((mode) => (
        <label key={mode} className="workflow-option">
          <input type="radio" name={name} checked={value === mode} onChange={() => onChange(mode)} />
          <span>
            <span className="workflow-option-title">{t(`workflow.start.${mode}`)}</span>
            <span className="workflow-meta">
              <VisibleText text={t(`workflow.start.${mode}Hint`, { branch: previous.branch, path: previous.path })} />
            </span>
            {mode === 'continue' && value === 'continue' && uncommittedFiles !== null && (
              <span className="workflow-meta" role="status">{t('workflow.start.uncommitted', { count: uncommittedFiles })}</span>
            )}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
