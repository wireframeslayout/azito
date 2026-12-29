import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createThreadConversation } from '../chat/createSession';
import NewChatForm from '../chat/NewChatForm';
import type { ChatSession } from '../chat/sessionTypes';
import { Button } from '../ui';
import ProjectChoice from './ProjectChoice';
import type { ThreadDetail } from './threadTypes';

interface ThreadComposerProps {
  thread: Pick<ThreadDetail, 'id' | 'projectId'>;
  onCreated: (session: ChatSession) => void;
  /** Absent where there is nothing to go back to. */
  onCancel?: () => void;
}

/** Starts a conversation of a thread. A thread across projects asks for the project first. */
export default function ThreadComposer({ thread, onCreated, onCancel }: ThreadComposerProps) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const [chosen, setChosen] = useState<number | null>(null);
  const projectId = thread.projectId ?? chosen;
  const choice = thread.projectId === null ? <ProjectChoice variant="chip" value={chosen} onChange={setChosen} /> : undefined;

  if (projectId === null) {
    return (
      <div className="chat-new">
        <h2 className="chat-new-title">{t('chat:newHeading')}</h2>
        <p className="chat-hint">{t('thread.chooseProjectFirst')}</p>
        <div className="chat-new-settings">
          {choice}
          {onCancel && <Button size="sm" onClick={onCancel}>{t('common:actions.cancel')}</Button>}
        </div>
      </div>
    );
  }
  return (
    <NewChatForm
      projectId={projectId}
      draftKey={`new-thread-${thread.id}`}
      create={(input) => createThreadConversation(thread.id, input)}
      place={choice}
      onCreated={onCreated}
      onCancel={onCancel}
    />
  );
}
