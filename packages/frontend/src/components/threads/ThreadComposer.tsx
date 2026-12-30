import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { createThreadConversation, type MadeConversation } from '../chat/createSession';
import { loadDraftChoices, saveDraftChoices } from '../chat/draftChoices';
import NewChatForm from '../chat/NewChatForm';
import { loadDraft } from '../transcript/transcriptDrafts';
import { Button } from '../ui';
import ProjectChoice from './ProjectChoice';
import { threadProjects } from './threadProjects';
import type { ThreadDetail } from './threadTypes';

interface ThreadComposerProps {
  thread: Pick<ThreadDetail, 'id' | 'projectId' | 'conversationList' | 'subthreads'>;
  /** Where what is written is kept: forms that may both be up have their own. */
  draftKey: string;
  onCreated: (session: MadeConversation, title: string | null, projectId: number) => void;
  /** Absent where there is nothing to go back to. */
  onCancel?: () => void;
}

/** Starts a conversation of a thread. A thread across projects asks for the project first. */
export default function ThreadComposer({ thread, draftKey, onCreated, onCancel }: ThreadComposerProps) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const { allProjects, projectsLoaded } = useWorkspaceCatalog();
  // Across projects: the project chosen for the draft. A text whose project is not known is asked about; with no text,
  // a thread with conversations starts from the project of the one made last. Taken once: a conversation made meanwhile
  // does not change what the person is writing for.
  const [chosen, setChosen] = useState<number | null>(() => {
    const saved = loadDraftChoices(draftKey);
    if (saved) return saved.projectId;
    return loadDraft(draftKey) === '' && thread.conversationList.length > 0 ? threadProjects(thread)[0] : null;
  });
  const gone = projectsLoaded && !allProjects.some((project) => project.id === chosen);
  const projectId = thread.projectId ?? (gone ? null : chosen);
  const choose = (next: number) => {
    setChosen(next);
    saveDraftChoices(draftKey, { projectId: next, serverName: '', cwd: '', settings: loadDraftChoices(draftKey)?.settings });
  };
  const choice = thread.projectId === null ? <ProjectChoice variant="chip" value={chosen} onChange={choose} /> : undefined;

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
      draftKey={draftKey}
      create={(input) => createThreadConversation(thread.id, input)}
      place={choice}
      onCreated={(session, title) => onCreated(session, title, projectId)}
      onCancel={onCancel}
    />
  );
}
