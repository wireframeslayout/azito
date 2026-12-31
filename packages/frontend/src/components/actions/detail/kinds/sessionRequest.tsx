import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { revealUnusual } from '../../../../lib/unusualCharacters';
import QuestionAnswerForm, { type Reply } from '../../../chat/requests/QuestionAnswerForm';
import { askedQuestions, type AskedQuestion } from '../../../chat/requests/questionInput';
import SessionAllowance from '../../../chat/requests/SessionAllowance';
import ToolInput from '../../../chat/requests/ToolInput';
import { ChoiceButtons, FormInput, VisibleText } from '../../../ui';
import RadioChoices from '../RadioChoices';
import SourceText from '../SourceText';
import { contentKey, defineKind, written, type DetailProps } from '../kindTypes';

type Detail = { request: RouteResponse<'GET /api/sessions/:id'>['requests'][number]; session: { id: number; number: number; title: string | null } };
type QuestionReply = { selected: string[]; text?: string };
/** The answers and the reason stay beside whichever decision is chosen; only what belongs to it is sent. */
type RequestDraft =
  | { action: 'answer'; answers: QuestionReply[] }
  | { action: 'allow'; scope: 'once' | 'session'; message?: string }
  | { action: 'deny'; message?: string; answers?: QuestionReply[] };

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

const answersOf = (draft: RequestDraft | null): QuestionReply[] => (draft && draft.action !== 'allow' ? draft.answers ?? [] : []);

const isAnswered = (answer: QuestionReply) => answer.selected.length > 0 || written(answer.text) !== undefined;

const repliesOf = (questions: AskedQuestion[], draft: RequestDraft | null, holds: (part: string) => boolean): Reply[] => (
  questions.map((question, index) => {
    const answer = draft?.action === 'answer' && holds(`q${index}`) ? draft.answers[index] : undefined;
    return {
      selected: question.options.flatMap((option, position) => (answer?.selected.includes(option.label) ? [position] : [])),
      text: answer?.text ?? '',
    };
  })
);

function Content({ detail, draft, setDraft, holds, press, disabled, submit, missing }: DetailProps<Detail, RequestDraft>) {
  const { t } = useTranslation('chat');
  const { kind, tool, input } = detail.request;
  const raw = input && (
    <>
      <div className="action-surface"><ToolInput tool={tool} input={input} /></div>
      <SourceText text={JSON.stringify(input, null, 2)} />
    </>
  );
  if (kind === 'permission') {
    return (
      <section className="action-section">
        <h4><VisibleText text={t('request.permission', { tool })} oneLine /></h4>
        {raw}
      </section>
    );
  }
  const questions = askedQuestions(input);
  if (!questions) return raw;
  const replies = repliesOf(questions, draft, holds);
  const answerMissingIndex = missing === 'answerAll' || missing === 'reselect'
    ? replies.findIndex((reply, index) => reply.selected.length === 0 && written(reply.text) === undefined || !holds(`q${index}`))
    : undefined;
  const previous = answersOf(draft);
  const write = (next: Reply[]) => {
    const changed = next.findIndex((reply, index) => reply.text !== replies[index].text || reply.selected.join() !== replies[index].selected.join());
    if (changed < 0) return;
    const answers = questions.map((question, index): QuestionReply => {
      if (index !== changed) return previous[index] ?? { selected: [] };
      const { selected, text } = next[index];
      return { selected: selected.map((position) => question.options[position].label), ...(text !== '' && { text }) };
    });
    setDraft({ action: 'answer', answers }, [`q${changed}`]);
  };
  return <QuestionAnswerForm questions={questions.map(shown)} replies={replies} disabled={disabled} press={press} answerMissingIndex={answerMissingIndex} onChange={write} onSubmit={submit} />;
}

function Answer({ detail, draft, setDraft, holds, press, disabled, missing }: DetailProps<Detail, RequestDraft>) {
  const { t } = useTranslation('chat');
  const { t: tw } = useTranslation('workspace');
  const { kind, canAllowForSession, sessionAllowance } = detail.request;
  const decided = draft && holds('decision') ? draft.action : null;
  if (kind === 'question') {
    const answers = draft && draft.action !== 'allow' ? draft.answers : undefined;
    return (
      <ChoiceButtons
        ariaLabel={tw('actions.detail.refuseLabel')}
        recommendedLabel={tw('actions.recommended')}
        options={[{ id: 'deny', label: t('request.deny') }]}
        value={decided === 'deny' ? 'deny' : null}
        onChange={(id) => (id ? setDraft({ action: 'deny', answers }, ['decision']) : setDraft(answers ? { action: 'answer', answers } : null, []))}
        pressValue={press}
        disabled={disabled}
      />
    );
  }
  // Offered only with what it would allow beside it.
  const allowance = canAllowForSession ? sessionAllowance : null;
  const message = draft && draft.action !== 'answer' ? draft.message : undefined;
  const value = draft?.action === 'allow' && decided ? draft.scope : decided;
  return (
    <>
      <RadioChoices
        ariaLabel={tw('actions.choices')}
        press={press}
        choices={[
          { value: 'once', label: t('request.allowOnce') },
          ...(allowance ? [{ value: 'session', label: t('request.allowSession') }] : []),
          { value: 'deny', label: t('request.deny') },
        ]}
        value={value}
        onSelect={(chosen) => setDraft(
          chosen === 'deny' ? { action: 'deny', message } : { action: 'allow', scope: chosen as 'once' | 'session', message }, ['decision'],
        )}
        disabled={disabled}
        answerMissing={missing === 'choose' || missing === 'reselect'}
      />
      {allowance && <SessionAllowance id={`allowance-${detail.request.id}`} items={allowance} />}
      {draft && draft.action !== 'answer' && (draft.action === 'deny' || message) && (
        <FormInput aria-label={t('request.reason')} placeholder={t('request.reason')} value={message ?? ''} maxLength={2000} disabled={disabled}
          onChange={(e) => setDraft({ ...draft, message: e.target.value }, [])}
        />
      )}
    </>
  );
}

export const sessionRequestKind = defineKind<Detail, RequestDraft>({
  Content,
  Answer,
  parts: ({ request }, item) => {
    const questions = askedQuestions(request.input);
    if (request.kind === 'permission' || !questions) {
      return { decision: contentKey(request.tool, request.input, request.canAllowForSession, request.sessionAllowance) };
    }
    return {
      decision: contentKey(null, item.rev),
      ...Object.fromEntries(questions.map(({ question, multiSelect, options, previews }, index) => (
        [`q${index}`, contentKey(question, multiSelect, options, previews)]
      ))),
    };
  },
  used: (draft) => (draft.action === 'answer'
    ? draft.answers.flatMap((answer, index) => (isAnswered(answer) ? [`q${index}`] : []))
    : ['decision']),
  questions: {
    entries: (draft) => answersOf(draft).flatMap((reply, index) => (isAnswered(reply) ? [{ part: `q${index}`, value: reply, words: reply.text }] : [])),
    rebuild: (draft, placed, parts) => {
      if (draft.action === 'allow' || !draft.answers) return draft;
      const asked = Object.keys(parts).filter((part) => part !== 'decision').length;
      return { ...draft, answers: Array.from({ length: asked }, (_, index) => (placed.get(`q${index}`) as QuestionReply | undefined) ?? { selected: [] }) };
    },
  },
  missing: (detail, draft) => {
    if (detail.request.kind === 'permission') return draft ? null : 'choose';
    if (draft?.action === 'deny') return null;
    const questions = askedQuestions(detail.request.input);
    const complete = draft?.action === 'answer' && questions !== null && draft.answers.length === questions.length
      && draft.answers.every(isAnswered);
    return complete ? null : 'answerAll';
  },
  contentOf: ({ request }) => ({
    tool: request.tool,
    input: JSON.stringify(request.input),
    allowance: JSON.stringify([request.canAllowForSession, request.sessionAllowance]),
  }),
  finalize: (draft, detail) => {
    if (draft.action === 'allow') return { action: 'allow', scope: draft.scope };
    if (draft.action === 'deny') return { action: 'deny', ...(written(draft.message) && { message: written(draft.message) }) };
    return {
      action: 'answer',
      answers: draft.answers.slice(0, askedQuestions(detail.request.input)!.length)
        .map(({ selected, text }) => ({ selected, ...(written(text) && { text: written(text) }) })),
    };
  },
});
