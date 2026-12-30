import type { RouteResponse } from '@azito/contract';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { revealUnusual } from '../../../../lib/unusualCharacters';
import { FormTextarea, VisibleText } from '../../../ui';
import type { WaitingItem } from '../../actionTypes';
import KeptText from '../KeptText';
import { AgentText } from '../QuoteCard';
import RadioChoices from '../RadioChoices';
import { defineKind, signature, written, type DetailProps } from '../kindTypes';

type Detail = Extract<RouteResponse<'GET /api/waiting-items/:source/:itemId'>['detail'], { questionsReadable: boolean }>;
type Value = { index: number; value: string | number; earlier?: string };
type Decision = { action: 'approve' | 'revise' | 'reject'; comment?: string };
type DecisionDraft = Decision | { action: 'answer'; answers: Value[] };

/** What cannot be read as questions is answered with text, as one. */
const askedCount = (detail: Detail) => (detail.questions ? detail.questions.length : 1);

const answersOf = (draft: DecisionDraft | null): Value[] => (draft?.action === 'answer' ? draft.answers : []);

const partsOf = (detail: Detail, item: WaitingItem): Record<string, string> => {
  if (item.kind === 'confirm') return { decision: signature(item.rev, detail.plan) };
  if (!detail.questions) return { q0: signature(item.rev) };
  return Object.fromEntries(detail.questions.map(({ text, type, options }, index) => [`q${index}`, signature(text, type, options)]));
};

const isAnswered = ({ value }: Value) => typeof value === 'number' || written(value) !== undefined;

function Question({ number, text, options, answer, holds, onChange, disabled, press }: {
  number: number;
  text: string;
  options?: string[];
  answer: Value | undefined;
  holds: boolean;
  onChange: (value: string | number, earlier: string | undefined) => void;
  disabled: boolean;
  press: (what: string) => string;
}) {
  const id = useId();
  const value = holds ? answer?.value : undefined;
  // Words given to a question that reads otherwise now are set aside before anything is written over them.
  const earlier = !holds && typeof answer?.value === 'string' && answer.value.trim() !== '' ? answer.value : answer?.earlier;
  return (
    <section className="action-section" aria-labelledby={id}>
      <h4 id={id}>{number > 0 && `${number}. `}<VisibleText text={text} /></h4>
      {options ? (
        <RadioChoices ariaLabel={revealUnusual(text, true)} press={press} choices={options.map((label, index) => ({ value: String(index), label }))}
          value={typeof value === 'number' ? String(value) : null} onSelect={(chosen) => onChange(Number(chosen), earlier)} disabled={disabled}
        />
      ) : (
        <FormTextarea rows={3} aria-labelledby={id} value={typeof value === 'string' ? value : ''} disabled={disabled}
          onChange={(e) => onChange(e.target.value, earlier)}
        />
      )}
      <KeptText text={earlier} />
    </section>
  );
}

function Content({ item, detail, draft, setDraft, holds, press, disabled }: DetailProps<Detail, DecisionDraft>) {
  const { t } = useTranslation('workspace');
  const answers = answersOf(draft);
  const question = (index: number, number: number, text: string, options?: string[]) => (
    <Question key={index} number={number} text={text} options={options} answer={answers.find((answer) => answer.index === index)}
      holds={holds(`q${index}`)} disabled={disabled} press={press}
      onChange={(value, earlier) => setDraft({
        action: 'answer',
        answers: [...answers.filter((answer) => answer.index !== index), { index, value, ...(earlier && { earlier }) }]
          .sort((a, b) => a.index - b.index),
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

function Answer({ item, draft, setDraft, holds, press, disabled }: DetailProps<Detail, DecisionDraft>) {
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
      />
      {decision && (decision.action !== 'reject' || decision.comment) && (
        <FormTextarea rows={2} aria-label={t(`actions.detail.plan.${decision.action === 'approve' ? 'approve' : 'revise'}Comment`)}
          placeholder={t(`actions.detail.plan.${decision.action === 'approve' ? 'approve' : 'revise'}Comment`)}
          value={decision.comment ?? ''} disabled={disabled} onChange={(e) => setDraft({ ...decision, comment: e.target.value }, [])}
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
