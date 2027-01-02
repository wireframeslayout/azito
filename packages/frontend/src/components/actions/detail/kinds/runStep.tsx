import type { RouteResponse } from '@azito/contract';
import { NOTHING_MERGED, readPrOtherBase } from '@azito/shared';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { FormTextarea, VisibleText } from '../../../ui';
import QuoteCard from '../QuoteCard';
import RadioChoices from '../RadioChoices';
import { readReason } from '../../../threads/workflow/reasonText';
import StepFiles from '../../../threads/workflow/StepFiles';
import { contentKey, defineKind, written, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { stepId: string }>;
/** The words and the evaluation stay beside whichever decision is chosen; only what belongs to it is sent. */
type Verdict = { action: 'approve' | 'reject' | 'recheck' | 'stop'; choice?: string; comment?: string };
type StepDraft = Verdict | { action: 'answer'; text: string };

/** As many characters as the hub takes of what is written back to a step. */
const STEP_TEXT_MAX = 4000;
/** The run cannot be moved on: said by the hub itself, not by an agent. */
const HELD = 'snapshot_mismatch';
/** In the list of answers of an evaluation: each partner keeps its own. */
const AS_ANSWERED = '';
const CHOICES = [['approve', 'approve'], ['reject', 'reject']] as const;
/** Of a push the hub has not found done. */
const PUSH_CHOICES = [['reject', 'redo'], ['recheck', 'recheck'], ['approve', 'accept'], ['stop', 'stop']] as const;

/** What the hub found of a push, of a batch or of a worktree is said in the screen's words; any other reason is quoted as it was written. */
function Reason({ reason }: { reason: string }) {
  const { t } = useTranslation('workspace');
  const other = readPrOtherBase(reason);
  if (other) return <p className="action-meta-line"><VisibleText text={t('workflow.run.prOtherBase', { ...other })} /></p>;
  const { words, quoted, numbers } = readReason(reason);
  if (!words.some((word) => word.startsWith('push_') || word === NOTHING_MERGED || word === 'read_only_changed')) return <QuoteCard label={t('actions.detail.agentText')} content={reason} />;
  return (
    <>
      <p className="action-meta-line"><VisibleText text={words.map((word) => t(`workflow.reason.${word}`, { n: numbers?.[word] })).join(' ')} /></p>
      {quoted !== '' && <QuoteCard label={t('actions.detail.agentText')} content={quoted} />}
    </>
  );
}

/** Whether an approval has to name the answer: a partner that waits gave none. */
const needsChoice = ({ choices, partners }: Detail): boolean => (
  choices !== null && partners.some((partner) => partner.state === 'confirm' && partner.choice === null)
);

function Content({ detail, draft, setDraft, holds, disabled, submit, missing }: DetailProps<Detail, StepDraft>) {
  const { t } = useTranslation('workspace');
  const agentText = t('actions.detail.agentText');
  const hubText = t('actions.detail.hubText');
  const reasons = detail.reasons.filter((reason) => reason !== HELD);
  const text = draft?.action === 'answer' && holds('q0') ? draft.text : '';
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
          {reasons.map((reason, index) => <Reason key={index} reason={reason} />)}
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
            return (
              <Fragment key={index}>
                {partner.summary !== null
                  ? <QuoteCard label={partner.byHub ? hubText : agentText} plain={partner.byHub} content={partner.summary} source={about} />
                  : <p className="action-meta-line"><VisibleText text={about} oneLine /></p>}
                <StepFiles files={partner.files} />
              </Fragment>
            );
          })}
        </section>
      )}
      {detail.previous.length > 0 && (
        <section className="action-section">
          <h4>{t('actions.detail.step.previous')}</h4>
          {detail.previous.map((entry, index) => (entry.summary !== null
            ? <QuoteCard key={index} label={entry.byHub ? hubText : agentText} plain={entry.byHub} content={entry.summary} source={entry.name} />
            : <p key={index} className="action-meta-line"><VisibleText text={entry.name} oneLine /></p>))}
        </section>
      )}
      {detail.question !== null && (
        <FormTextarea rows={3} maxLength={STEP_TEXT_MAX} aria-label={t('actions.detail.step.answer')} placeholder={t('actions.detail.step.answer')}
          value={text} disabled={disabled} data-answer-missing={missing === 'text' ? '' : undefined}
          onChange={(e) => setDraft(e.target.value === '' ? null : { action: 'answer', text: e.target.value }, ['q0'])}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) submit(); }}
        />
      )}
    </>
  );
}

function Answer({ detail, draft, setDraft, holds, press, disabled, missing }: DetailProps<Detail, StepDraft>) {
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
        choices={(detail.canRecheck ? PUSH_CHOICES : CHOICES).map(([value, key]) => ({ value, label: t(`actions.detail.step.${key}`) }))}
        value={action}
        onSelect={(chosen) => setDraft({ ...verdict, action: chosen as Verdict['action'] }, ['decision'])}
        disabled={disabled}
        answerMissing={missing === 'choose' || missing === 'reselect'}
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
          answerMissing={missing === 'evaluation'}
        />
      )}
      {verdict && (verdict.action === 'reject' || verdict.comment) && (
        <FormTextarea rows={2} maxLength={STEP_TEXT_MAX} aria-label={t('actions.detail.step.instruction')} placeholder={t('actions.detail.step.instruction')}
          value={verdict.comment ?? ''} disabled={disabled} data-answer-missing={missing === 'comment' ? '' : undefined} onChange={(e) => setDraft({ ...verdict, comment: e.target.value }, [])}
        />
      )}
    </>
  );
}

export const runStepKind = defineKind<Detail, StepDraft>({
  Content,
  Answer,
  parts: (detail, item): Record<string, string> => (detail.question !== null ? { q0: contentKey(detail.question) } : {
    // The `rev` of a confirmation is the hub's own name of what a person reads of it.
    decision: contentKey(null, item.rev, detail.choices),
    evaluation: contentKey(detail.choices),
  }),
  used: (draft) => {
    if (draft.action === 'answer') return draft.text.trim() === '' ? [] : ['q0'];
    return draft.action === 'approve' && draft.choice !== undefined ? ['decision', 'evaluation'] : ['decision'];
  },
  questions: {
    entries: (draft) => {
      if (draft.action !== 'answer') return [{ part: 'decision', value: draft, words: draft.comment, inField: true }];
      return draft.text.trim() === '' ? [] : [{ part: 'q0', value: draft, words: draft.text }];
    },
    rebuild: (draft, placed, parts) => {
      if (draft.action !== 'answer') return parts.decision ? draft : { action: 'answer', text: '' };
      return (placed.get('q0') as StepDraft | undefined) ?? { action: 'answer', text: '' };
    },
  },
  finalize: (draft) => {
    if (draft.action === 'answer') return { action: 'answer', text: draft.text };
    if (draft.action === 'reject') return { action: 'reject', comment: draft.comment };
    if (draft.action === 'recheck' || draft.action === 'stop') return { action: draft.action };
    return draft.choice === undefined ? { action: 'approve' } : { action: 'approve', choice: draft.choice };
  },
  missing: (detail, draft) => {
    if (detail.question !== null) return draft?.action === 'answer' && written(draft.text) !== undefined ? null : 'text';
    if (draft?.action === 'reject') return written(draft.comment) === undefined ? 'comment' : null;
    if (draft?.action === 'recheck' || draft?.action === 'stop') return null;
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
