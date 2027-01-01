import type { WorkflowRunPreview } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Notice, VisibleText } from '../../ui';

/** What is to be known, before the start, of the step that pushes. */
export default function PushNotices({ preview }: { preview: WorkflowRunPreview }) {
  const { t } = useTranslation('workspace');
  return preview.notices.map(({ code, stepId, registeredOnly }) => {
    const step = preview.steps.find((candidate) => candidate.id === stepId)!.label;
    const key = code === 'push_no_remote' && preview.target.skipPr ? 'push_only_no_remote'
      : registeredOnly ? 'pr_registered_only' : code;
    return (
      <Notice key={code} tone={code === 'pr_by_hub' || code === 'pr_by_agent' ? 'info' : 'warning'}>
        <VisibleText text={t(`workflow.pushNotice.${key}`, { step })} />
      </Notice>
    );
  });
}
