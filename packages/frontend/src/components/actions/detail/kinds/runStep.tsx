import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { FormTextarea, VisibleText } from '../../../ui';
import QuoteCard from '../QuoteCard';
import RadioChoices from '../RadioChoices';
import { defineKind, written, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { stepId: string }>;
type StepDraft =
  | { action: 'approve'; choice?: string }
  | { action: 'reject'; comment: string }
  | { action: 'answer'; text: string };

/** As many characters as the hub takes of what is written back to a step. */
const STEP_TEXT_MAX = 4000;
/** The run cannot be moved on: said by the hub itself, not by an agent. */
const HELD = 'snapshot_mismatch';
/** In the list of answers of an evaluation: each partner keeps its own. */
const AS_ANSWERED = '';

/** Whether an approval has to name the answer: a partner that waits gave none. */
const needsChoice = ({ choices, partners }: Detail): boolean => (
  choices !== null && partners.some((partner) => partner.state === 'confirm' && partner.choice === null)
);

function Content({ detail, draft, setDraft, disabled, submit }: DetailProps<Detail, StepDraft>) {
  const { t } = useTranslation('workspace');
  const agentText = t('actions.detail.agentText');
  const reasons = detail.reasons.filter((reason) => reason !== HELD);
  return (
    <>
      <p className="action-meta-line">
        <VisibleText oneLine
          text={[detail.workflow, detail.stepLabel, t('actions.detail.step.attempt', { attempt: detail.attempt })].filter(Boolean).join(' · ')}
        />
      </p>
      {detail.question !== null && <QuoteCard label={agentText} content={detail.question} />}
      {reasons.length > 0 && (
        <section className="action-section">
          <h4>{t('actions.detail.step.reasons')}</h4>
          {reasons.map((reason, index) => <QuoteCard key={index} label={agentText} content={reason} />)}
        </section>
      )}
      {detail.partners.length > 0 && (
        <section className="action-section">
          <h4>{t('actions.detail.step.partners')}</h4>
          {detail.partners.map((partner, index) => {
            const about = [
              partner.name ?? partner.profile, partner.sessionNumber !== null && `W-${partner.sessionNumber}`,
              partner.choice !== null && t('actions.detail.step.chose', { choice: partner.choice }),
            ].filter(Boolean).join(' · ');
            return partner.summary !== null
              ? <QuoteCard key={index} label={agentText} content={partner.summary} source={about} />
              : <p key={index} className="action-meta-line"><VisibleText text={about} oneLine /></p>;
          })}
        </section>
      )}
      {detail.previous.length > 0 && (
        <section className="action-section">
          <h4>{t('actions.detail.step.previous')}</h4>
          {detail.previous.map((entry, index) => (entry.summary !== null
            ? <QuoteCard key={index} label={agentText} content={entry.summary} source={entry.name} />
            : <p key={index} className="action-meta-line"><VisibleText text={entry.name} oneLine /></p>))}
        </section>
      )}
      {detail.question !== null && (
        <FormTextarea rows={3} maxLength={STEP_TEXT_MAX} aria-label={t('actions.detail.step.answer')} placeholder={t('actions.detail.step.answer')}
          value={draft?.action === 'answer' ? draft.text : ''} disabled={disabled}
          onChange={(e) => setDraft(e.target.value === '' ? null : { action: 'answer', text: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) submit(); }}
        />
      )}
    </>
  );
}

function Answer({ detail, draft, setDraft, disabled }: DetailProps<Detail, StepDraft>) {
  const { t } = useTranslation('workspace');
  if (detail.question !== null) return null;
  return (
    <>
      <RadioChoices
        ariaLabel={t('actions.choices')}
        choices={[{ value: 'approve', label: t('actions.detail.step.approve') }, { value: 'reject', label: t('actions.detail.step.reject') }]}
        value={draft?.action === 'approve' || draft?.action === 'reject' ? draft.action : null}
        onSelect={(action) => setDraft(action === 'approve' ? { action: 'approve' } : { action: 'reject', comment: '' })}
        disabled={disabled}
      />
      {draft?.action === 'approve' && detail.choices !== null && (
        <RadioChoices
          ariaLabel={t('actions.detail.step.evaluation')}
          choices={[
            ...(needsChoice(detail) ? [] : [{ value: AS_ANSWERED, label: t('actions.detail.step.asAnswered') }]),
            ...detail.choices.map((choice) => ({ value: choice, label: choice })),
          ]}
          value={draft.choice ?? (needsChoice(detail) ? null : AS_ANSWERED)}
          onSelect={(choice) => setDraft(choice === AS_ANSWERED ? { action: 'approve' } : { action: 'approve', choice })}
          disabled={disabled}
        />
      )}
      {draft?.action === 'reject' && (
        <FormTextarea rows={2} maxLength={STEP_TEXT_MAX} aria-label={t('actions.detail.step.instruction')} placeholder={t('actions.detail.step.instruction')}
          value={draft.comment} disabled={disabled} onChange={(e) => setDraft({ action: 'reject', comment: e.target.value })}
        />
      )}
    </>
  );
}

export const runStepKind = defineKind<Detail, StepDraft>({
  Content,
  Answer,
  missing: (detail, draft) => {
    if (detail.question !== null) return draft?.action === 'answer' && written(draft.text) !== undefined ? null : 'text';
    if (draft?.action === 'reject') return written(draft.comment) === undefined ? 'comment' : null;
    if (draft?.action !== 'approve') return 'choose';
    return needsChoice(detail) && draft.choice === undefined ? 'evaluation' : null;
  },
  contentOf: ({ reasons, question, choices, partners, previous }) => ({
    reasons: JSON.stringify(reasons),
    question: question ?? '',
    choices: JSON.stringify(choices),
    partners: JSON.stringify(partners),
    previous: JSON.stringify(previous),
  }),
  unanswerable: (_item, detail) => (detail.reasons.includes(HELD) ? 'held' : null),
});
