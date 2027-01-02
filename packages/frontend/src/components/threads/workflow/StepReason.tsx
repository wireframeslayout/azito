import type { WorkflowRunProgress } from '@azito/contract';
import { readPrOtherBase } from '@azito/shared';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import QuoteCard from '../../actions/detail/QuoteCard';
import { VisibleText } from '../../ui';
import { readReason } from './reasonText';

export type ReasonPart = WorkflowRunProgress['steps'][number]['partners'][number]['reasonParts'][number];

/** A hub of before says no parts: who wrote a reason is then not known. */
export const partsOf = (reason: string, parts: readonly ReasonPart[] | undefined): readonly ReasonPart[] => (
  parts ?? [{ hub: null, agent: null, unknown: reason }]
);

/** The hub's words in the screen's words; what of them it quotes stands apart, the names in it marked as names. */
function HubWords({ text, className }: { text: string; className: string }) {
  const { t } = useTranslation('workspace');
  const other = readPrOtherBase(text);
  if (other) return <p className={className}><VisibleText text={t('workflow.run.prOtherBase', { ...other })} /></p>;
  const { words, quoted, numbers } = readReason(text);
  return (
    <>
      {words.length > 0 && <p className={className}><VisibleText text={words.map((word) => t(`workflow.reason.${word}`, { n: numbers?.[word] })).join(' ')} /></p>}
      {quoted !== '' && <QuoteCard label={t('actions.detail.hubText')} plain marksNames content={quoted} />}
    </>
  );
}

/**
 * Why a step failed or waits. What an agent wrote is shown as it is written, said to be an agent's, whatever it reads as;
 * text whose writer was not kept is shown the same way and said to be that.
 */
export default function StepReason({ parts, className }: { parts: readonly ReasonPart[]; className: string }) {
  const { t } = useTranslation('workspace');
  return parts.map(({ hub, agent, unknown }, index) => (
    <Fragment key={index}>
      {hub !== null && <HubWords text={hub} className={className} />}
      {agent !== null && <QuoteCard label={t('actions.detail.agentText')} plain content={agent} />}
      {unknown !== undefined && <QuoteCard label={t('actions.detail.unknownWriterText')} plain content={unknown} />}
    </Fragment>
  ));
}
