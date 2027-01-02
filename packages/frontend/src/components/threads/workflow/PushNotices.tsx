import type { WorkflowRunPreview } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Notice, VisibleText } from '../../ui';

/** What is to be known, before the start, of the step that pushes. */
export default function PushNotices({ preview }: { preview: WorkflowRunPreview }) {
  const { t } = useTranslation('workspace');
  // Who opens the PR is not said as if it were sure, where it is said beside it that there may be none.
  const uncertain = preview.notices.some((notice) => notice.code === 'pr_uncertain');
  return preview.notices.map(({ code, stepId, registeredOnly }) => {
    const step = preview.steps.find((candidate) => candidate.id === stepId)!.label;
    const key = code === 'push_no_remote' && preview.target.skipPr ? 'push_only_no_remote'
      : registeredOnly ? 'pr_registered_only'
        : uncertain && (code === 'pr_by_hub' || code === 'pr_by_agent') ? `${code}_if_possible` as const : code;
    return (
      <Notice key={code} tone={code === 'pr_by_hub' || code === 'pr_by_agent' ? 'info' : 'warning'}>
        <VisibleText text={t(`workflow.pushNotice.${key}`, { step })} />
      </Notice>
    );
  });
}
