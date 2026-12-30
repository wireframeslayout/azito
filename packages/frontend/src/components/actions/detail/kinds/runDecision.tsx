import type { RouteResponse } from '@azito/contract';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { revealUnusual } from '../../../../lib/unusualCharacters';
import { FormTextarea, VisibleText } from '../../../ui';
import { AgentMarkdown } from '../QuoteCard';
import RadioChoices from '../RadioChoices';
import { defineKind, written, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { questionsReadable: boolean }>;
type Value = { index: number; value: string | number };
type DecisionDraft =
  | { action: 'approve' | 'revise' | 'reject'; comment?: string }
  | { action: 'answer'; answers: Value[] };

/** What cannot be read as questions is answered with text, as one. */
const questionsOf = (detail: Detail) => detail.questions ?? [];
const askedCount = (detail: Detail) => (detail.questions ? detail.questions.length : 1);

const answersOf = (draft: DecisionDraft | null): Value[] => (draft?.action === 'answer' ? draft.answers : []);

function Question({ number, text, options, value, onChange, disabled }: {
  number: number;
  text: string;
  options?: string[];
  value: string | number | undefined;
  onChange: (value: string | number) => void;
  disabled: boolean;
}) {
  const id = useId();
  return (
    <section className="action-section" aria-labelledby={id}>
      <h4 id={id}>{number > 0 && `${number}. `}<VisibleText text={text} /></h4>
      {options ? (
        <RadioChoices ariaLabel={revealUnusual(text, true)} choices={options.map((label, index) => ({ value: String(index), label }))}
          value={typeof value === 'number' ? String(value) : null} onSelect={(chosen) => onChange(Number(chosen))} disabled={disabled}
        />
      ) : (
        <FormTextarea rows={3} aria-labelledby={id} value={typeof value === 'string' ? value : ''} disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </section>
  );
}

function Content({ item, detail, draft, setDraft, disabled }: DetailProps<Detail, DecisionDraft>) {
  const { t } = useTranslation('workspace');
  const answers = answersOf(draft);
  const set = (index: number, value: string | number) => setDraft({
    action: 'answer', answers: [...answers.filter((answer) => answer.index !== index), { index, value }].sort((a, b) => a.index - b.index),
  });
  const valueOf = (index: number) => answers.find((answer) => answer.index === index)?.value;
  return (
    <>
      {(detail.serverName || detail.branch) && (
        <p className="action-meta-line"><VisibleText text={[detail.serverName, detail.branch].filter(Boolean).join(' · ')} oneLine /></p>
      )}
      {item.kind === 'confirm' && detail.plan !== null && <div className="action-surface"><AgentMarkdown content={detail.plan} /></div>}
      {item.kind === 'todo' && (detail.questionsReadable
        ? questionsOf(detail).map((question, index) => (
          <Question key={index} number={index + 1} text={question.text} options={question.type === 'select' ? question.options : undefined}
            value={valueOf(index)} onChange={(value) => set(index, value)} disabled={disabled}
          />
        ))
        : <Question number={0} text={t('actions.detail.unreadableQuestions')} value={valueOf(0)} onChange={(value) => set(0, value)} disabled={disabled} />)}
    </>
  );
}

function Answer({ item, draft, setDraft, disabled }: DetailProps<Detail, DecisionDraft>) {
  const { t } = useTranslation('workspace');
  if (item.kind !== 'confirm') return null;
  const decision = draft && draft.action !== 'answer' ? draft : null;
  return (
    <>
      <RadioChoices
        ariaLabel={t('actions.choices')}
        choices={(['approve', 'revise', 'reject'] as const).map((value) => ({ value, label: t(`actions.detail.plan.${value}`) }))}
        value={decision?.action ?? null}
        onSelect={(action) => setDraft({ action: action as 'approve' | 'revise' | 'reject', comment: decision?.comment })}
        disabled={disabled}
      />
      {decision && decision.action !== 'reject' && (
        <FormTextarea rows={2} aria-label={t(`actions.detail.plan.${decision.action}Comment`)} placeholder={t(`actions.detail.plan.${decision.action}Comment`)}
          value={decision.comment ?? ''} disabled={disabled} onChange={(e) => setDraft({ ...decision, comment: e.target.value })}
        />
      )}
    </>
  );
}

export const runDecisionKind = defineKind<Detail, DecisionDraft>({
  Content,
  Answer,
  missing: (detail, draft, item) => {
    if (item.kind === 'confirm') {
      if (!draft || draft.action === 'answer') return 'choose';
      return draft.action === 'revise' && written(draft.comment) === undefined ? 'comment' : null;
    }
    const answers = answersOf(draft).filter(({ value }) => typeof value === 'number' || written(value) !== undefined);
    return answers.length === askedCount(detail) ? null : 'answerAll';
  },
  contentOf: ({ plan, questions, branch, serverName }) => ({
    plan: plan ?? '',
    questions: JSON.stringify(questions),
    branch: branch ?? '',
    server: serverName ?? '',
  }),
  finalize: (draft) => {
    if (draft.action === 'answer' || draft.action === 'revise') return draft;
    if (draft.action === 'reject' || written(draft.comment) === undefined) return { action: draft.action };
    return draft;
  },
});
