import { useTranslation } from 'react-i18next';
import { useChatSessions } from '../../../hooks/useChatSessions';
import type { ThreadNote } from './ThreadNoteBackend';

/** Who wrote a version of the note: this user, or a conversation by its `W-` number and title. */
export function useNoteWriter(): (updatedBy: ThreadNote['updatedBy']) => string {
  const { t } = useTranslation('workspace');
  const chats = useChatSessions();
  return (updatedBy) => {
    if (updatedBy?.kind === 'operator') return t('threadReferences.note.you');
    const chat = chats.find((entry) => entry.id === updatedBy?.sessionId);
    if (!chat) return t('threadReferences.note.conversation');
    return [`W-${chat.number}`, chat.title].filter(Boolean).join(' ');
  };
}
