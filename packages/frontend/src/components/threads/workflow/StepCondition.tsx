import { useTranslation } from 'react-i18next';
import { VisibleText } from '../../ui';

/** What a step waits for, and the answers it is run for. */
export default function StepCondition({ step, labelOf }: {
  step: { after: string[]; when?: Record<string, string> };
  labelOf: (id: string) => string;
}) {
  const { t } = useTranslation('workspace');
  const when = Object.entries(step.when ?? {}).map(([id, value]) => t('workflow.when', { step: labelOf(id), value }));
  const after = step.after.length > 1 ? [t('workflow.after', { steps: step.after.map(labelOf).join(', ') })] : [];
  const lines = [...after, ...when];
  if (lines.length === 0) return null;
  return <p className="workflow-meta"><VisibleText text={lines.join(' · ')} /></p>;
}
