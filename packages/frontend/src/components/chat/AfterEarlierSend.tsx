import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Spinner } from '../ui';
import { useEarlierSend } from './draftSend';
import type { SessionRefusal } from './sessionErrors';

/** What is said of a send that outlives its form, where "conversation" is not the word for what it makes. */
export interface EarlierSendWording {
  sending: string;
  hint: string;
  failed: (reason: string) => string;
}

interface AfterEarlierSendProps {
  draftKey: string;
  wording?: EarlierSendWording;
  onCancel?: () => void;
  /** Around what is shown while waiting. */
  className?: string;
  /** Drawn once no earlier send is under way, with why it failed. What it reads of the draft is read then. */
  children: (failed: SessionRefusal | null) => ReactNode;
}

/**
 * Waits out a send of the draft that goes on after its form. Whatever keeps a part of the draft in its state (the text,
 * the project) goes inside: taken before the wait, it could send what was written since to where the earlier one went.
 */
export default function AfterEarlierSend({ draftKey, wording, onCancel, className, children }: AfterEarlierSendProps) {
  const { t } = useTranslation(['chat', 'common']);
  const earlier = useEarlierSend(draftKey);
  if (!earlier.waiting) return children(earlier.failed);
  return (
    <div className={className}>
      <div className="chat-new">
        <h2 className="chat-new-title">{t('newHeading')}</h2>
        <p className="chat-new-sending" role="status"><Spinner size={14} />{wording?.sending ?? t('earlierSend.sending')}</p>
        <p className="chat-hint">{wording?.hint ?? t('earlierSend.hint')}</p>
        {onCancel && <div className="chat-new-settings"><Button size="sm" onClick={onCancel}>{t('common:actions.close')}</Button></div>}
      </div>
    </div>
  );
}
