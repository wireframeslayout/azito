import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowRunPreview } from '@azito/contract';
import { Notice, VisibleText } from '../../ui';

interface ExternalTextCheckProps {
  text: NonNullable<WorkflowRunPreview['externalText']>;
  checked: boolean;
  onChange: (checked: boolean) => void;
  checkRef: Ref<HTMLInputElement>;
}

/** What someone outside wrote on the thread, with the person's word that they read it right under it. */
export default function ExternalTextCheck({ text, checked, onChange, checkRef }: ExternalTextCheckProps) {
  const { t } = useTranslation('workspace');
  return (
    <>
      <Notice tone="warning">
        <p className="workflow-external-label">{t('workflow.start.external')}</p>
        <div className="workflow-external">
          <p><VisibleText text={text.title} /></p>
          <p><VisibleText text={text.description} /></p>
        </div>
      </Notice>
      <label className="workflow-option">
        <input ref={checkRef} type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span>{t('workflow.start.externalRead')}</span>
      </label>
    </>
  );
}
