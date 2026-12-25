import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { relativeTime } from '../../lib/relativeTime';
import { Badge, type BadgeTone, Button, EmptyState, ListRow, ListRowGroup, LoadingState, Notice, PageContainer, PageHeader, SegmentedToggle } from '../ui';
import NewChatForm from './NewChatForm';
import { sessionErrorText } from './sessionErrors';
import SessionMark, { markOf } from './SessionMark';
import type { ChatSession } from './sessionTypes';
import { folderName, useFolders } from './useStartFolders';
import { useSessionList } from './useSessions';

/** Said in words beside the dot; an idle one says nothing. */
const MARK_TONES: Record<Exclude<ReturnType<typeof markOf>, 'idle'>, BadgeTone> = {
  waiting: 'orange', running: 'green', background: 'accent', needs_resolution: 'orange', error: 'red',
};

interface ChatListProps {
  projectId: number;
  onOpen: (sessionId: number, title: string | null) => void;
}

export default function ChatList({ projectId, onOpen }: ChatListProps) {
  const { t, i18n } = useTranslation('chat');
  const [archived, setArchived] = useState(false);
  const [starting, setStarting] = useState(false);
  const list = useSessionList(projectId, archived);
  // Chats run on the hub's own machine for now, so one server's folders name them all.
  const folders = useFolders(projectId, list.data?.[0]?.serverName ?? '');

  const row = (session: ChatSession) => {
    const mark = markOf(session);
    return (
    <ListRow
      key={session.id}
      icon={<SessionMark session={session} />}
      iconTone="plain"
      title={session.title ?? t('untitled', { id: session.id })}
      description={<span title={session.cwd}>{`${folderName(session.cwd, folders)} · ${relativeTime(session.updatedAt, i18n.language)}`}</span>}
      chips={mark === 'idle' && session.owner !== 'cli' ? undefined : (
        <>
          {session.owner === 'cli' && <Badge tone="accent">{t('cli.inUse')}</Badge>}
          {mark !== 'idle' && <Badge tone={MARK_TONES[mark]}>{t(`activity.${mark}`)}</Badge>}
        </>
      )}
      onClick={() => onOpen(session.id, session.title)}
    />
    );
  };

  const body = () => {
    if (list.loading && !list.data) return <LoadingState />;
    if (!list.data) {
      return (
        <Notice tone="danger" role="alert" action={<Button size="sm" onClick={list.refresh}>{t('retry')}</Button>}>
          {list.error ? sessionErrorText(t, list.error) : t('loadFailed')}
        </Notice>
      );
    }
    if (list.data.length === 0) return <EmptyState title={t(archived ? 'emptyArchived' : 'empty')} />;
    // Most recently used first.
    return <ListRowGroup>{[...list.data].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id).map(row)}</ListRowGroup>;
  };

  return (
    <PageContainer maxWidth={760}>
      <PageHeader title={t('title')} />
      <div className="chat-list-toolbar">
        <SegmentedToggle
          ariaLabel={t('filter')}
          value={archived ? 'archived' : 'open'}
          onChange={(value) => setArchived(value === 'archived')}
          options={[{ value: 'open', label: t('open') }, { value: 'archived', label: t('archived') }]}
        />
        <Button variant="primary" onClick={() => setStarting(true)} disabled={starting}>{t('new')}</Button>
      </div>
      {starting && <NewChatForm projectId={projectId} onCancel={() => setStarting(false)} onCreated={(session, title) => { setStarting(false); onOpen(session.id, title); }} />}
      {body()}
    </PageContainer>
  );
}
