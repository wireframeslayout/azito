import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../storage/entryText';
import { Badge, Button, EmptyState, ListRow, ListRowGroup, LoadingState, Notice, PageContainer, PageHeader, SegmentedToggle } from '../ui';
import NewChatForm from './NewChatForm';
import { sessionErrorText } from './sessionErrors';
import type { ChatSession } from './sessionTypes';
import { useSessionList } from './useSessions';

interface ChatListProps {
  projectId: number;
  onOpen: (sessionId: number, title: string | null) => void;
}

export default function ChatList({ projectId, onOpen }: ChatListProps) {
  const { t, i18n } = useTranslation('chat');
  const [archived, setArchived] = useState(false);
  const [starting, setStarting] = useState(false);
  const list = useSessionList(projectId, archived);

  const row = (session: ChatSession) => (
    <ListRow
      key={session.id}
      title={session.title ?? t('untitled', { id: session.id })}
      description={`${session.serverName} · ${session.cwd} · ${formatDateTime(session.updatedAt.replace(' ', 'T') + (session.updatedAt.endsWith('Z') ? '' : 'Z'), i18n.language)}`}
      chips={session.activity === 'idle' ? undefined : <Badge tone={session.activity === 'needs_resolution' ? 'orange' : 'accent'}>{t(`activity.${session.activity}`)}</Badge>}
      onClick={() => onOpen(session.id, session.title)}
    />
  );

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
    return <ListRowGroup>{list.data.map(row)}</ListRowGroup>;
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
      {starting && <NewChatForm projectId={projectId} onCancel={() => setStarting(false)} onCreated={(session) => { setStarting(false); onOpen(session.id, session.title); }} />}
      {body()}
    </PageContainer>
  );
}
