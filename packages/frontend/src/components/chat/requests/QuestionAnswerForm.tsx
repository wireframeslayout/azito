import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { isImeKey } from '../../../lib/ime';
import { PendingQuestionCard } from '../../transcript/PendingQuestionCard';
import { FormTextarea } from '../../ui';
import type { AskedQuestion } from './questionInput';

export interface Reply {
  selected: number[];
  text: string;
}

interface QuestionAnswerFormProps {
  questions: AskedQuestion[];
  replies: Reply[];
  disabled: boolean;
  onChange: (replies: Reply[]) => void;
  onSubmit: () => void;
  footer?: ReactNode;
  /** `data-press` of an option: for a caller that checks a click against what was pressed. */
  press?: (what: string) => string;
  answerMissingIndex?: number;
}

/** Choosing the answers of a request's questions, or writing one's own. It sends nothing. */
export default function QuestionAnswerForm({ questions, replies, disabled, onChange, onSubmit, footer, press, answerMissingIndex }: QuestionAnswerFormProps) {
  const { t } = useTranslation('chat');
  const set = (index: number, reply: Reply) => onChange(replies.map((each, i) => (i === index ? reply : each)));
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
      choice={{ selected: replies.map((reply) => reply.selected), disabled, onSelect: select, press: press && ((q, o) => press(`${q}:${o}`)), answerMissingIndex }}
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
            {(!disabled || replies[index].text) && <FormTextarea
              rows={1}
              aria-label={t('request.ownAnswerFor', { question: question.question })}
              placeholder={t('request.ownAnswer')}
              value={replies[index].text}
              disabled={disabled}
              data-answer-missing={answerMissingIndex === index && question.options.length === 0 ? '' : undefined}
              onChange={(e) => write(index, question, e.target.value)}
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent) || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
                e.preventDefault();
                onSubmit();
              }}
            />}
          </>
        );
      }}
      footer={footer}
    />
  );
}
