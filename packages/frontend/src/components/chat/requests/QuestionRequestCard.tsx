import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useSharedState } from '../../../hooks/useSharedState';
import { isImeKey } from '../../../lib/ime';
import { PendingQuestionCard } from '../../transcript/PendingQuestionCard';
import { Button, FormTextarea } from '../../ui';
import { askedQuestions, type AskedQuestion } from './questionInput';
import RequestStatus from './RequestStatus';
import { requestKey, requestStatusKey, useRequestAnswer } from './useRequestAnswer';
import type { SessionRequest } from '../sessionTypes';

interface QuestionRequestCardProps {
  sessionId: number;
  request: SessionRequest;
  /** Kept by the caller: the input is gone once the request is closed. */
  input: Record<string, unknown> | null;
  onSettled: () => void;
}

interface Reply {
  selected: number[];
  text: string;
}

export default function QuestionRequestCard({ sessionId, request, input, onSettled }: QuestionRequestCardProps) {
  const { t } = useTranslation('chat');
  const questions = askedQuestions(input);
  const { state, send } = useRequestAnswer(sessionId, request.id, onSettled);
  const [replies, setReplies] = useSharedState<Reply[]>(`${requestKey(sessionId, request.id)}:replies`, () => (questions ?? []).map(() => ({ selected: [], text: '' })));
  const hintId = useId();
  const status = requestStatusKey(request, state);
  const locked = status !== null;

  if (!questions) {
    return <div className="chat-request"><strong>{t('request.question')}</strong><RequestStatus request={request} state={state} /></div>;
  }

  const set = (index: number, reply: Reply) => setReplies((all) => all.map((each, i) => (i === index ? reply : each)));
  const complete = replies.every((reply) => reply.selected.length > 0 || reply.text.trim() !== '');
  const submit = () => {
    if (locked || !complete) return;
    void send({
      action: 'answer',
      answers: questions.map((question, index) => {
        const { selected, text } = replies[index];
        const written = text.trim();
        return { selected: selected.map((option) => question.options[option].label), ...(written && { text: written }) };
      }),
    });
  };
  // One answer for a single choice: choosing an option and writing one's own replace each other.
  const select = (index: number, option: number) => {
    const { selected, text } = replies[index];
    if (!questions[index].multiSelect) return set(index, { selected: [option], text: '' });
    set(index, { text, selected: selected.includes(option) ? selected.filter((o) => o !== option) : [...selected, option].sort((a, b) => a - b) });
  };
  const write = (index: number, question: AskedQuestion, text: string) => set(index, { text, selected: question.multiSelect || text === '' ? replies[index].selected : [] });

  return (
    <PendingQuestionCard
      questions={questions}
      choice={{ selected: replies.map((reply) => reply.selected), disabled: locked, onSelect: select }}
      below={(index) => {
        const question = questions[index];
        const previews = replies[index].selected.filter((option) => question.previews[option]);
        return (
          <>
            {previews.map((option) => (
              <pre key={option} className="chat-request-code" tabIndex={0} aria-label={t('request.preview', { name: question.options[option].label })}>
                {question.previews[option]}
              </pre>
            ))}
            {(!locked || replies[index].text) && <FormTextarea
              rows={1}
              aria-label={t('request.ownAnswerFor', { question: question.question })}
              placeholder={t('request.ownAnswer')}
              value={replies[index].text}
              disabled={locked}
              onChange={(e) => write(index, question, e.target.value)}
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent) || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
                e.preventDefault();
                submit();
              }}
            />}
          </>
        );
      }}
      footer={(
        <div className="chat-request-footer">
          {!locked && (
            <div className="chat-request-actions">
              <Button variant="primary" size="sm" aria-disabled={!complete || undefined} aria-describedby={complete ? undefined : hintId} onClick={submit}>{t('request.send')}</Button>
              <Button size="sm" onClick={() => void send({ action: 'deny' })}>{t('request.deny')}</Button>
              {!complete && <span id={hintId} className="chat-request-status">{t('request.chooseAll')}</span>}
            </div>
          )}
          <RequestStatus request={request} state={state} />
        </div>
      )}
    />
  );
}
