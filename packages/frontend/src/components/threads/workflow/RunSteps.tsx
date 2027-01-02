import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowRunProgress } from '@azito/contract';
import { useHeldStill } from '../../../hooks/useHeldStill';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { useToast } from '../../../hooks/useToast';
import { formatWindowId, readPrOtherBase } from '@azito/shared';
import QuoteCard from '../../actions/detail/QuoteCard';
import { Button, Chip, VisibleText, WindowActivityIndicator, type ChipTone } from '../../ui';
import { Icon, type IconName } from '../../ui/Icon';
import BatchItems, { type BatchItemsProps } from './batch/BatchItems';
import { readReason } from './reasonText';
import StepCondition from './StepCondition';
import StepFiles from './StepFiles';
import { byLevel } from '../../workflows/stepLevels';

type Step = WorkflowRunProgress['steps'][number];
type Status = Step['status'];

const STATUS: Record<Status, { tone: ChipTone; icon: IconName | null }> = {
  pending: { tone: 'default', icon: null },
  running: { tone: 'accent', icon: null },
  confirm: { tone: 'orange', icon: 'warning' },
  done: { tone: 'green', icon: 'circle-check' },
  failed: { tone: 'red', icon: 'warning' },
  skipped: { tone: 'default', icon: null },
  stopped: { tone: 'default', icon: null },
  not_run: { tone: 'default', icon: null },
};

export interface RunStepsProps {
  steps: WorkflowRunProgress['steps'];
  /** The run may still move on. */
  active: boolean;
  onOpenChat: (sessionId: number) => void;
  /** An item that awaits the person, for a step or a sub-thread of a batch. */
  onOpenItem: BatchItemsProps['onOpenItem'];
}

function StepStatusChip({ status }: { status: Status }) {
  const { t } = useTranslation('workspace');
  const { tone, icon } = STATUS[status];
  return (
    <Chip tone={tone} className="workflow-status">
      {status === 'running' && <WindowActivityIndicator status="working" />}
      {icon && <Icon name={icon} size={14} />}
      {t(`workflow.status.${status}`)}
    </Chip>
  );
}

function PartnerRow({ partner, summarized, onOpenChat }: {
  partner: Step['partners'][number];
  /** Its summary is said otherwise: the hub's own count of the sub-threads, which are listed. */
  summarized: boolean;
  onOpenChat: RunStepsProps['onOpenChat'];
}) {
  const { t } = useTranslation('workspace');
  const { sessionId, sessionNumber, name, choice, summary, reason, state, pushCheck } = partner;
  // What is said of a PR that goes elsewhere is said at the head of the run.
  const why = reason === null || readPrOtherBase(reason) ? null : readReason(reason);
  return (
    <li className="workflow-run-partner">
      <div className="workflow-run-partner-head">
        {name !== null && <span className="workflow-partner-name"><VisibleText text={name} oneLine /></span>}
        <span className="workflow-meta">{t(`workflow.partnerState.${state}`)}</span>
        {choice !== null && <span className="workflow-meta"><VisibleText text={t('workflow.run.chose', { choice })} oneLine /></span>}
        {sessionId !== null && sessionNumber !== null && (
          <Button size="sm" variant="ghost" data-press={pressValue('chat', String(partner.rowId), sessionId)} onClick={() => onOpenChat(sessionId)}>
            <Icon name="transcript" size={14} /> {t('workflow.run.openChat', { number: formatWindowId(sessionNumber) })}
          </Button>
        )}
      </div>
      {summary !== null && !summarized && <QuoteCard label={t('workflow.run.summary')} content={summary} />}
      {/* Always there while the step runs, so that what appears in it is read out. */}
      <p className="workflow-meta workflow-push" aria-live="polite">
        {pushCheck !== null && (pushCheck !== 'checking' || state === 'running') && pushCheck !== 'verified' && t(`workflow.push.${pushCheck}`)}
      </p>
      <StepFiles files={partner.files} />
      {why && why.words.length > 0 && <p className="workflow-meta">{why.words.map((word) => t(`workflow.reason.${word}`, { n: why.numbers?.[word] })).join(' ')}</p>}
      {why && why.quoted !== '' && <QuoteCard label={t('workflow.run.reason')} content={why.quoted} />}
    </li>
  );
}

/** The steps of a run in the order they can begin, with who carries each out. */
export default function RunSteps({ steps, active, onOpenChat, onOpenItem }: RunStepsProps) {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const { pressed, handlers } = useHeldStill();
  // What is being pressed stays where it is until its click has come.
  const [shown, setShown] = useState(steps);
  if (!pressed && shown !== steps) setShown(steps);
  const guard = usePressGuard(() => showToast(t('workflow.run.pressedChanged')));
  const labelOf = (id: string) => shown.find((step) => step.id === id)!.label;
  const said = steps.filter((step) => step.status === 'running' || step.status === 'confirm')
    .map((step) => `${step.label}: ${t(`workflow.status.${step.status}`)}`).join(', ');
  return (
    <div {...guard.handlers}>
      <p className="sr-only" aria-live="polite">{said}</p>
      <div {...handlers}>
        <ol className="workflow-levels" aria-label={t('workflow.start.steps')}>
          {byLevel(shown).map(({ level, relation, steps: grouped }) => (
            <li key={level}>
              {grouped.length > 1 && <p className="workflow-level-label">{t(`workflow.level.${relation}`)}</p>}
              <ul className={grouped.length > 1 ? 'workflow-steps is-beside' : 'workflow-steps'}>
                {grouped.map((step) => (
                  <li key={step.id} className="workflow-step" data-status={step.status}>
                    <div className="workflow-step-head">
                      <h4 className="workflow-step-name"><VisibleText text={step.label} /></h4>
                      <StepStatusChip status={step.status} />
                      {step.kind === 'evaluate' && <Chip tone="purple">{t('workflow.evaluate')}</Chip>}
                      {step.attempt > 1 && <Chip tone="orange">{t('workflow.run.attempt', { attempt: step.attempt })}</Chip>}
                    </div>
                    {step.question !== undefined && <p className="workflow-meta"><VisibleText text={step.question} /></p>}
                    <StepCondition step={step} labelOf={labelOf} />
                    {step.partners.length > 0 && (
                      <ul className="workflow-run-partners">
                        {step.partners.map((partner) => (
                          <PartnerRow key={partner.rowId} partner={partner} summarized={(step.items?.length ?? 0) > 0} onOpenChat={onOpenChat} />
                        ))}
                      </ul>
                    )}
                    {step.items && step.items.length > 0 && (
                      <BatchItems items={step.items} active={active} onOpenItem={onOpenItem} />
                    )}
                    {step.waitingItem && (
                      <Button size="sm" variant="primary" data-press={pressValue('item', step.id, step.waitingItem.source, step.waitingItem.id)}
                        onClick={() => onOpenItem(step.waitingItem!)}>
                        {t('workflow.run.openItem')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
