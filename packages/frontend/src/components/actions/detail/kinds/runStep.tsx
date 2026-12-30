import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { FormTextarea, VisibleText } from '../../../ui';
import KeptText from '../KeptText';
import QuoteCard from '../QuoteCard';
import RadioChoices from '../RadioChoices';
import { defineKind, signature, written, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { stepId: string }>;
/** The words and the evaluation stay beside whichever decision is chosen; only what belongs to it is sent. */
type Verdict = { action: 'approve' | 'reject'; choice?: string; comment?: string };
type StepDraft = Verdict | { action: 'answer'; text: string; earlier?: string };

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

function Content({ detail, draft, setDraft, holds, disabled, submit }: DetailProps<Detail, StepDraft>) {
  const { t } = useTranslation('workspace');
  const agentText = t('actions.detail.agentText');
  const reasons = detail.reasons.filter((reason) => reason !== HELD);
  const given = draft?.action === 'answer' ? draft : null;
  const text = given && holds('q0') ? given.text : '';
  // Words given to a question that reads otherwise now are set aside before anything is written over them.
  const earlier = given && !holds('q0') && given.text.trim() !== '' ? given.text : given?.earlier;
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
          value={text} disabled={disabled}
          onChange={(e) => setDraft(e.target.value === '' && !earlier ? null : { action: 'answer', text: e.target.value, ...(earlier && { earlier }) }, ['q0'])}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) submit(); }}
        />
      )}
      {detail.question !== null && <KeptText text={earlier} />}
    </>
  );
}

function Answer({ detail, draft, setDraft, holds, press, disabled }: DetailProps<Detail, StepDraft>) {
  const { t } = useTranslation('workspace');
  if (detail.question !== null) return null;
  const verdict = draft && draft.action !== 'answer' ? draft : null;
  const action = verdict && holds('decision') ? verdict.action : null;
  const evaluation = verdict?.choice === undefined
    ? (needsChoice(detail) ? null : AS_ANSWERED)
    : (holds('evaluation') ? verdict.choice : null);
  return (
    <>
      <RadioChoices
        ariaLabel={t('actions.choices')}
        press={press}
        choices={[{ value: 'approve', label: t('actions.detail.step.approve') }, { value: 'reject', label: t('actions.detail.step.reject') }]}
        value={action}
        onSelect={(chosen) => setDraft({ ...verdict, action: chosen as Verdict['action'] }, ['decision'])}
        disabled={disabled}
      />
      {verdict?.action === 'approve' && action !== null && detail.choices !== null && (
        <RadioChoices
          ariaLabel={t('actions.detail.step.evaluation')}
          press={press}
          choices={[
            ...(needsChoice(detail) ? [] : [{ value: AS_ANSWERED, label: t('actions.detail.step.asAnswered') }]),
            ...detail.choices.map((choice) => ({ value: choice, label: choice })),
          ]}
          value={evaluation}
          onSelect={(choice) => {
            const { choice: _before, ...rest } = verdict;
            setDraft(choice === AS_ANSWERED ? rest : { ...rest, choice }, ['evaluation']);
          }}
          disabled={disabled}
        />
      )}
      {verdict && (verdict.action === 'reject' || verdict.comment) && (
        <FormTextarea rows={2} maxLength={STEP_TEXT_MAX} aria-label={t('actions.detail.step.instruction')} placeholder={t('actions.detail.step.instruction')}
          value={verdict.comment ?? ''} disabled={disabled} onChange={(e) => setDraft({ ...verdict, comment: e.target.value }, [])}
        />
      )}
    </>
  );
}

export const runStepKind = defineKind<Detail, StepDraft>({
  Content,
  Answer,
  parts: (detail, item) => ({
    q0: signature(detail.question),
    decision: signature(item.rev, detail.reasons, detail.partners, detail.previous, detail.choices),
    evaluation: signature(detail.choices),
  }),
  used: (draft) => {
    if (draft.action === 'answer') return draft.text.trim() === '' ? [] : ['q0'];
    return draft.action === 'approve' && draft.choice !== undefined ? ['decision', 'evaluation'] : ['decision'];
  },
  finalize: (draft) => {
    if (draft.action === 'answer') return { action: 'answer', text: draft.text };
    if (draft.action === 'reject') return { action: 'reject', comment: draft.comment };
    return draft.choice === undefined ? { action: 'approve' } : { action: 'approve', choice: draft.choice };
  },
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
