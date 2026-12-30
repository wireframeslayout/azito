import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { revealUnusual } from '../../../../lib/unusualCharacters';
import QuestionAnswerForm, { type Reply } from '../../../chat/requests/QuestionAnswerForm';
import { askedQuestions, type AskedQuestion } from '../../../chat/requests/questionInput';
import SessionAllowance from '../../../chat/requests/SessionAllowance';
import ToolInput from '../../../chat/requests/ToolInput';
import { ChoiceButtons, FormInput, VisibleText } from '../../../ui';
import RadioChoices from '../RadioChoices';
import { defineKind, written, type DetailProps } from '../kindTypes';

type Detail = { request: RouteResponse<'GET /api/sessions/:id'>['requests'][number]; session: { id: number; number: number; title: string | null } };
type QuestionReply = { selected: string[]; text?: string };
type RequestDraft =
  | { action: 'answer'; answers: QuestionReply[] }
  | { action: 'allow'; scope: 'once' | 'session' }
  | { action: 'deny'; message?: string };

/** What is drawn of a question, with what the eye cannot tell named. The answer is made of the labels as they were sent. */
const shown = (question: AskedQuestion): AskedQuestion => ({
  ...question,
  question: revealUnusual(question.question),
  header: question.header === undefined ? undefined : revealUnusual(question.header, true),
  options: question.options.map(({ label, description }) => ({
    label: revealUnusual(label, true), description: description === undefined ? undefined : revealUnusual(description),
  })),
  previews: question.previews.map((preview) => (preview === undefined ? undefined : revealUnusual(preview))),
});

const repliesOf = (questions: AskedQuestion[], draft: RequestDraft | null): Reply[] => questions.map((question, index) => {
  const answer = draft?.action === 'answer' ? draft.answers[index] : undefined;
  return {
    selected: question.options.flatMap((option, position) => (answer?.selected.includes(option.label) ? [position] : [])),
    text: answer?.text ?? '',
  };
});

const answerOf = (questions: AskedQuestion[], replies: Reply[]): RequestDraft => ({
  action: 'answer',
  answers: replies.map(({ selected, text }, index) => ({
    selected: selected.map((position) => questions[index].options[position].label), ...(text !== '' && { text }),
  })),
});

function Content({ detail, draft, setDraft, disabled, submit }: DetailProps<Detail, RequestDraft>) {
  const { t } = useTranslation('chat');
  const { kind, tool, input } = detail.request;
  if (kind === 'permission') {
    return (
      <section className="action-section">
        <h4><VisibleText text={t('request.permission', { tool })} oneLine /></h4>
        {input && <div className="action-surface"><ToolInput tool={tool} input={input} /></div>}
      </section>
    );
  }
  const questions = askedQuestions(input);
  if (!questions) return input && <div className="action-surface"><ToolInput tool={tool} input={input} /></div>;
  return (
    <QuestionAnswerForm
      questions={questions.map(shown)}
      replies={repliesOf(questions, draft)}
      disabled={disabled}
      onChange={(replies) => setDraft(answerOf(questions, replies))}
      onSubmit={submit}
    />
  );
}

function Answer({ detail, draft, setDraft, disabled }: DetailProps<Detail, RequestDraft>) {
  const { t } = useTranslation('chat');
  const { t: tw } = useTranslation('workspace');
  const { kind, canAllowForSession, sessionAllowance } = detail.request;
  if (kind === 'question') {
    return (
      <ChoiceButtons
        ariaLabel={tw('actions.detail.refuseLabel')}
        recommendedLabel={tw('actions.recommended')}
        options={[{ id: 'deny', label: t('request.deny') }]}
        value={draft?.action === 'deny' ? 'deny' : null}
        onChange={(id) => setDraft(id ? { action: 'deny' } : null)}
        disabled={disabled}
      />
    );
  }
  // Offered only with what it would allow beside it.
  const allowance = canAllowForSession ? sessionAllowance : null;
  const value = draft?.action === 'allow' ? draft.scope : draft?.action ?? null;
  return (
    <>
      <RadioChoices
        ariaLabel={tw('actions.choices')}
        choices={[
          { value: 'once', label: t('request.allowOnce') },
          ...(allowance ? [{ value: 'session', label: t('request.allowSession') }] : []),
          { value: 'deny', label: t('request.deny') },
        ]}
        value={value}
        onSelect={(chosen) => setDraft(chosen === 'deny' ? { action: 'deny' } : { action: 'allow', scope: chosen as 'once' | 'session' })}
        disabled={disabled}
      />
      {allowance && <SessionAllowance id={`allowance-${detail.request.id}`} items={allowance} />}
      {draft?.action === 'deny' && (
        <FormInput aria-label={t('request.reason')} placeholder={t('request.reason')} value={draft.message ?? ''} maxLength={2000} disabled={disabled}
          onChange={(e) => setDraft({ action: 'deny', ...(e.target.value !== '' && { message: e.target.value }) })}
        />
      )}
    </>
  );
}

export const sessionRequestKind = defineKind<Detail, RequestDraft>({
  Content,
  Answer,
  missing: (detail, draft) => {
    if (detail.request.kind === 'permission') return draft ? null : 'choose';
    if (draft?.action === 'deny') return null;
    const questions = askedQuestions(detail.request.input);
    const complete = draft?.action === 'answer' && questions !== null && draft.answers.length === questions.length
      && draft.answers.every((answer) => answer.selected.length > 0 || written(answer.text) !== undefined);
    return complete ? null : 'answerAll';
  },
  contentOf: ({ request }) => ({
    tool: request.tool,
    input: JSON.stringify(request.input),
    allowance: JSON.stringify([request.canAllowForSession, request.sessionAllowance]),
  }),
  finalize: (draft) => {
    if (draft.action === 'deny') return { action: 'deny', ...(written(draft.message) && { message: written(draft.message) }) };
    if (draft.action !== 'answer') return draft;
    return {
      action: 'answer',
      answers: draft.answers.map(({ selected, text }) => ({ selected, ...(written(text) && { text: written(text) }) })),
    };
  },
});
