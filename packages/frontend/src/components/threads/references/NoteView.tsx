import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useChatSessions } from '../../../hooks/useChatSessions';
import { formatRelativeTime } from '../../../utils/time';
import MarkdownRenderer from '../../MarkdownRenderer';
import { Button, LoadingState, Notice } from '../../ui';
import type { ActivityHost } from '../activity/threadActivityContext';
import { useActivityNotices, useSectionRead } from '../activity/useThreadActivity';

type Note = RouteResponse<'GET /api/threads/:id/note'>;

export default function NoteView({ host, isVisible }: { host: ActivityHost; isVisible: boolean }) {
  const { t, i18n } = useTranslation(['workspace', 'chat']);
  const chats = useChatSessions();
  const id = String(host.threadId);
  const note = useSectionRead<Note>(id, isVisible, () => callApiWithStatus('GET /api/threads/:id/note', { params: { id } }), { poll: false });
  useActivityNotices(host, ['note'], note.request);

  const writer = ({ updatedBy }: Note): string => {
    if (updatedBy?.kind === 'operator') return t('threadReferences.note.you');
    const chat = chats.find((entry) => entry.id === updatedBy?.sessionId);
    if (!chat) return t('threadReferences.note.conversation');
    return chat.title ?? t('chat:untitled', { number: chat.number });
  };

  const body = () => {
    const { data, error } = note;
    if (!data) return error ? null : <LoadingState />;
    if (data.version === 0 || data.body.trim() === '' || data.updatedAt === null) {
      return <p className="references-empty">{t('threadReferences.note.empty')}</p>;
    }
    return (
      <>
        <p className="reference-note-by">
          {writer(data)} · <time dateTime={data.updatedAt} title={new Date(data.updatedAt).toLocaleString(i18n.language)}>{formatRelativeTime(data.updatedAt)}</time>
        </p>
        <MarkdownRenderer key={i18n.language} content={data.body} className="reference-note-body"
          remoteImageLabel={(url) => t('threadReferences.note.loadImage', { url })}
        />
      </>
    );
  };

  return (
    <section className="references-memo" aria-labelledby={`references-memo-${id}`}>
      <h3 id={`references-memo-${id}`} className="references-subtitle">{t('threadActivity.kind.note')}</h3>
      {note.error && (
        <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => note.refresh()}>{t('threadReferences.retry')}</Button>}>
          {t('threadReferences.note.loadFailed')}
        </Notice>
      )}
      {body()}
    </section>
  );
}
