import type { RouteResponse } from '@azito/contract';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { revealUnusual } from '../../../../lib/unusualCharacters';
import { FormTextarea, VisibleText } from '../../../ui';
import type { WaitingItem } from '../../actionTypes';
import { AgentText } from '../QuoteCard';
import RadioChoices from '../RadioChoices';
import { contentKey, defineKind, written, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { questionsReadable: boolean }>;
type Value = { index: number; value: string | number };
type Decision = { action: 'approve' | 'revise' | 'reject'; comment?: string };
type DecisionDraft = Decision | { action: 'answer'; answers: Value[] };

/** What cannot be read as questions is answered with text, as one. */
const askedCount = (detail: Detail) => (detail.questions ? detail.questions.length : 1);

const answersOf = (draft: DecisionDraft | null): Value[] => (draft?.action === 'answer' ? draft.answers : []);

const partsOf = (detail: Detail, item: WaitingItem): Record<string, string> => {
  // The `rev` of a plan is the hub's own name of its whole text.
  if (item.kind === 'confirm') return { decision: contentKey(null, item.rev) };
  if (!detail.questions) return { q0: contentKey(null, item.rev) };
  return Object.fromEntries(detail.questions.map(({ text, type, options }, index) => [`q${index}`, contentKey(text, type, options ?? null)]));
};

const isAnswered = ({ value }: Value) => typeof value === 'number' || written(value) !== undefined;

function Question({ number, text, options, value, onChange, disabled, press, answerMissing }: {
  number: number;
  text: string;
  options?: string[];
  value: string | number | undefined;
  onChange: (value: string | number) => void;
  disabled: boolean;
  press: (what: string) => string;
  answerMissing: boolean;
}) {
  const id = useId();
  return (
    <section className="action-section" aria-labelledby={id}>
      <h4 id={id}>{number > 0 && `${number}. `}<VisibleText text={text} /></h4>
      {options ? (
        <RadioChoices ariaLabel={revealUnusual(text, true)} press={press} choices={options.map((label, index) => ({ value: String(index), label }))}
          value={typeof value === 'number' ? String(value) : null} onSelect={(chosen) => onChange(Number(chosen))} disabled={disabled} answerMissing={answerMissing}
        />
      ) : (
        <FormTextarea rows={3} aria-labelledby={id} value={typeof value === 'string' ? value : ''} disabled={disabled} data-answer-missing={answerMissing ? '' : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </section>
  );
}

function Content({ item, detail, draft, setDraft, holds, press, disabled, missing }: DetailProps<Detail, DecisionDraft>) {
  const { t } = useTranslation('workspace');
  const answers = answersOf(draft);
  const answered = new Set(answers.filter(isAnswered).map(({ index }) => index));
  const firstMissingQuestion = missing === 'answerAll' || missing === 'reselect'
    ? Array.from({ length: askedCount(detail) }, (_, index) => index).find((index) => !answered.has(index) || !holds(`q${index}`))
    : undefined;
  const question = (index: number, number: number, text: string, options?: string[]) => (
    <Question key={index} number={number} text={text} options={options} disabled={disabled} press={press} answerMissing={firstMissingQuestion === index}
      value={holds(`q${index}`) ? answers.find((answer) => answer.index === index)?.value : undefined}
      onChange={(value) => setDraft({
        action: 'answer',
        answers: [...answers.filter((answer) => answer.index !== index), { index, value }].sort((a, b) => a.index - b.index),
      }, [`q${index}`])}
    />
  );
  return (
    <>
      {(detail.serverName || detail.branch) && (
        <p className="action-meta-line"><VisibleText text={[detail.serverName, detail.branch].filter(Boolean).join(' · ')} oneLine /></p>
      )}
      {item.kind === 'confirm' && detail.plan !== null && <div className="action-surface"><AgentText content={detail.plan} /></div>}
      {item.kind === 'todo' && (detail.questions
        ? detail.questions.map(({ text, type, options }, index) => question(index, index + 1, text, type === 'select' ? options : undefined))
        : question(0, 0, t('actions.detail.unreadableQuestions')))}
    </>
  );
}

function Answer({ item, draft, setDraft, holds, press, disabled, missing }: DetailProps<Detail, DecisionDraft>) {
  const { t } = useTranslation('workspace');
  if (item.kind !== 'confirm') return null;
  const decision = draft && draft.action !== 'answer' ? draft : null;
  const value = decision && holds('decision') ? decision.action : null;
  return (
    <>
      <RadioChoices
        ariaLabel={t('actions.choices')}
        press={press}
        choices={(['approve', 'revise', 'reject'] as const).map((action) => ({ value: action, label: t(`actions.detail.plan.${action}`) }))}
        value={value}
        onSelect={(action) => setDraft({ action: action as Decision['action'], comment: decision?.comment }, ['decision'])}
        disabled={disabled}
        answerMissing={missing === 'choose' || missing === 'reselect'}
      />
      {decision && (decision.action !== 'reject' || decision.comment) && (
        <FormTextarea rows={2} aria-label={t(`actions.detail.plan.${decision.action === 'approve' ? 'approve' : 'revise'}Comment`)}
          placeholder={t(`actions.detail.plan.${decision.action === 'approve' ? 'approve' : 'revise'}Comment`)}
          value={decision.comment ?? ''} disabled={disabled} data-answer-missing={missing === 'comment' ? '' : undefined} onChange={(e) => setDraft({ ...decision, comment: e.target.value }, [])}
        />
      )}
    </>
  );
}

export const runDecisionKind = defineKind<Detail, DecisionDraft>({
  Content,
  Answer,
  parts: partsOf,
  used: (draft) => (draft.action === 'answer' ? draft.answers.filter(isAnswered).map(({ index }) => `q${index}`) : ['decision']),
  questions: {
    entries: (draft) => (draft.action !== 'answer'
      ? [{ part: 'decision', value: draft, words: draft.comment, inField: true }]
      : draft.answers.filter(isAnswered).map(({ index, value }) => ({
        part: `q${index}`, value, words: typeof value === 'string' ? value : undefined,
      }))),
    rebuild: (draft, placed, parts) => {
      // The plan gave way to questions: its decision is of no use to them.
      if (draft.action !== 'answer') return parts.decision ? draft : { action: 'answer', answers: [] };
      return {
        action: 'answer',
        answers: [...placed].map(([part, value]) => ({ index: Number(part.slice(1)), value: value as Value['value'] }))
          .sort((a, b) => a.index - b.index),
      };
    },
  },
  missing: (detail, draft, item) => {
    if (item.kind === 'confirm') {
      if (!draft || draft.action === 'answer') return 'choose';
      return draft.action === 'revise' && written(draft.comment) === undefined ? 'comment' : null;
    }
    const answers = answersOf(draft).filter((answer) => answer.index < askedCount(detail) && isAnswered(answer));
    return answers.length === askedCount(detail) ? null : 'answerAll';
  },
  contentOf: ({ plan, questions, branch, serverName }) => ({
    plan: plan ?? '',
    questions: JSON.stringify(questions),
    branch: branch ?? '',
    server: serverName ?? '',
  }),
  finalize: (draft, detail) => {
    if (draft.action === 'answer') {
      return {
        action: 'answer',
        answers: draft.answers.filter((answer) => answer.index < askedCount(detail) && isAnswered(answer)).map(({ index, value }) => ({ index, value })),
      };
    }
    if (draft.action === 'revise') return draft;
    if (draft.action === 'reject' || written(draft.comment) === undefined) return { action: draft.action };
    return draft;
  },
});
