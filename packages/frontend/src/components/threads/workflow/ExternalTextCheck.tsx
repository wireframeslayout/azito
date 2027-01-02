import { useId, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowRunPreview } from '@azito/contract';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { Notice, VisibleText } from '../../ui';

interface ExternalTextCheckProps {
  text: NonNullable<WorkflowRunPreview['externalText']>;
  /** What is sent for a sub-thread of a batch: read as well where it is not the description as it is. */
  request?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The head of the text: where the person is taken to read it. */
  headRef: Ref<HTMLParagraphElement>;
}

/** What someone outside wrote on the thread, with the person's word that they read it right under it. */
export default function ExternalTextCheck({ text, request, checked, onChange, headRef }: ExternalTextCheckProps) {
  const { t } = useTranslation('workspace');
  const headId = useId();
  const textId = useId();
  // The word is of the text that was there as the press began: one that changed under the finger has not been read.
  const guard = usePressGuard(() => {});
  return (
    <div role="group" aria-labelledby={headId} className="workflow-external-group">
      <Notice tone="warning">
        <p ref={headRef} id={headId} tabIndex={-1} className="workflow-external-label">{t('workflow.start.external')}</p>
        {/* In a card the text scrolls inside it, which the keyboard has to reach. */}
        <div id={textId} className="workflow-external" tabIndex={request === undefined ? undefined : 0}>
          {text.title !== '' && <p><VisibleText text={text.title} /></p>}
          <p><VisibleText text={text.description} /></p>
          {request !== undefined && request !== text.description.trim() && (
            <>
              <p className="workflow-external-label">{t('workflow.batchStart.sent')}</p>
              <p><VisibleText text={request} /></p>
            </>
          )}
        </div>
      </Notice>
      <div {...guard.handlers}>
        <label className="workflow-option" data-press={pressValue('read', headId, text.title, text.description, request)}>
          <input type="checkbox" checked={checked} aria-describedby={textId} onChange={(event) => onChange(event.target.checked)} />
          <span>{t('workflow.start.externalRead')}</span>
        </label>
      </div>
    </div>
  );
}
