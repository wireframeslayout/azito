import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useSharedState } from '../../../hooks/useSharedState';
import { Button } from '../../ui';
import QuestionAnswerForm, { type Reply } from './QuestionAnswerForm';
import { askedQuestions } from './questionInput';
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
  return (
    <QuestionAnswerForm
      questions={questions}
      replies={replies}
      disabled={locked}
      onChange={(next) => setReplies(() => next)}
      onSubmit={submit}
      footer={(
        <div className="chat-request-footer" data-request-card={locked ? undefined : true}>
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
