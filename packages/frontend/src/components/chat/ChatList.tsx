import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { relativeTime } from '../../lib/relativeTime';
import { Badge, type BadgeTone, Button, EmptyState, ListRow, ListRowGroup, LoadingState, Notice, PageContainer, PageHeader, SegmentedToggle } from '../ui';
import NewChatForm from './NewChatForm';
import { sessionErrorText } from './sessionErrors';
import SessionMark, { markOf } from './SessionMark';
import { ChatTitle } from './ChatTitle';
import type { ChatSession } from './sessionTypes';
import { familyOrder } from './familyOrder';
import { folderName, useFolders } from './useStartFolders';
import { useSessionList } from './useSessions';

/** Said in words beside the dot; an idle one says nothing. */
const MARK_TONES: Record<Exclude<ReturnType<typeof markOf>, 'idle'>, BadgeTone> = {
  waiting: 'orange', running: 'green', background: 'accent', needs_resolution: 'orange', unreachable: 'orange', error: 'red',
};

interface ChatListProps {
  projectId: number;
  onOpen: (sessionId: number, title: string | null) => void;
}

export default function ChatList({ projectId, onOpen }: ChatListProps) {
  const { t, i18n } = useTranslation('chat');
  const [archived, setArchived] = useState(false);
  const [starting, setStarting] = useState(false);
  // After a cancel the button that opened the form is there again: the focus goes back to it.
  const newRef = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    if (starting || !cancelled.current) return;
    cancelled.current = false;
    newRef.current?.focus();
  }, [starting]);
  const list = useSessionList(projectId, archived);
  // Folder names come from one server's list: a folder of another server is named after itself.
  const folders = useFolders(projectId, list.data?.[0]?.serverName ?? '');

  const row = ({ session, under }: { session: ChatSession; under: boolean }) => {
    const mark = markOf(session);
    const from = session.forkedFrom;
    const where = `${folderName(session.cwd, folders)} · ${relativeTime(session.updatedAt, i18n.language)}`;
    return (
    <ListRow
      key={session.id}
      icon={<SessionMark session={session} />}
      iconTone="plain"
      title={<ChatTitle title={session.title} number={session.number} />}
      description={(
        <span title={session.cwd}>
          {from ? `${t('fork.fromReply', { name: from.title ?? t('untitled', { number: from.number }) })} · ${where}` : where}
        </span>
      )}
      style={under ? { paddingLeft: 'var(--space-5)' } : undefined}
      chips={mark === 'idle' && session.owner !== 'cli' && session.schedules.length === 0 ? undefined : (
        <>
          {session.schedules.length > 0 && <Badge>{t('schedules.badge')}</Badge>}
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
    return <ListRowGroup>{familyOrder(list.data).map(row)}</ListRowGroup>;
  };

  // Starting one takes the place of the list; cancelling brings it back.
  if (starting) {
    return (
      <PageContainer maxWidth={760}>
        <NewChatForm projectId={projectId} onCancel={() => { cancelled.current = true; setStarting(false); }} onCreated={(session, title) => { setStarting(false); onOpen(session.id, title); }} />
      </PageContainer>
    );
  }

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
        <Button ref={newRef} variant="primary" onClick={() => setStarting(true)}>{t('new')}</Button>
      </div>
      {body()}
    </PageContainer>
  );
}
