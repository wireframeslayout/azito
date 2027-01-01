import { useTranslation } from 'react-i18next';
import type { WorkflowRunPreview } from '@azito/contract';
import { VisibleText } from '../../../ui';
import StepPreviewList from '../StepPreviewList';
import BatchOrder from './BatchOrder';
import type { DraftItem } from './batchModel';

interface BatchSummaryProps {
  preview: WorkflowRunPreview & { batch: NonNullable<WorkflowRunPreview['batch']> };
  items: readonly DraftItem[];
  titleOf: (threadId: number) => string;
}

/** Whether the batch ends with its one PR. */
export const prOf = ({ batch, target }: BatchSummaryProps['preview']): 'onePr' | 'noPr' => (
  batch.pushes && !target.skipPr ? 'onePr' : 'noPr'
);

/** What a start of the batch does, the points first and the steps folded away. */
export default function BatchSummary({ preview, items, titleOf }: BatchSummaryProps) {
  const { t } = useTranslation(['workspace', 'automations']);
  const { batch, target, steps } = preview;
  const ran = [steps, batch.workflow?.steps ?? [], batch.fix?.steps ?? []].flat();
  const permissions = [...new Set(ran.flatMap((step) => step.profiles.map((profile) => profile.permissionMode))
    .filter((mode) => mode !== null))];
  const facts: [string, string][] = [
    ['count', t('workflow.batchStart.summary.countValue', { count: items.length })],
    ['parallel', String(batch.maxParallel)],
    ['base', target.baseBranch ?? '—'],
    ['branch', target.workBranch ?? t('workflow.start.workBranchAuto')],
    // The words of the check before an automation is turned on.
    ['permissions', permissions.length > 0
      ? permissions.map((mode) => t(`automations:review.mode.${mode}`)).join(t('workflow.batchStart.footSeparator'))
      : t('workflow.batchStart.summary.defaultPermission')],
  ];
  return (
    <section className="batch-summary" aria-label={t('workflow.batchStart.summary.title')}>
      <h3 className="batch-heading">{t('workflow.batchStart.summary.title')}</h3>
      <dl className="batch-facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{t(`workflow.batchStart.summary.${name}`)}</dt>
            <dd><VisibleText text={value} /></dd>
          </div>
        ))}
      </dl>
      <p className="workflow-meta">{t(`workflow.batchStart.summary.${prOf(preview)}`)}</p>
      <p className="workflow-meta">{t('workflow.batchStart.summary.conflict')}</p>
      <BatchOrder items={items} maxParallel={batch.maxParallel} titleOf={titleOf} />
      {([['each', batch.workflow], ['fix', batch.fix]] as const).map(([name, workflow]) => workflow && (
        <details key={name} className="batch-steps">
          <summary>
            <VisibleText text={t(`workflow.batchStart.summary.${name}`, { workflow: workflow.label, count: workflow.steps.length })} />
          </summary>
          {/* What is wrong with a step of these is said with what is wrong as a whole. */}
          <StepPreviewList steps={workflow.steps} problems={[]} />
        </details>
      ))}
    </section>
  );
}
