import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { Button, LoadingState, Notice } from '../ui';
import ChatComposer from '../transcript/ChatComposer';
import { deriveContextHistory } from '../transcript/inputHistory';
import TranscriptLog from '../transcript/TranscriptLog';
import { useChatCommands } from '../transcript/useChatCommands';
import { useTranscriptStyle } from '../transcript/transcriptStyle';
import { ConversationChoice } from './ConversationChoice';
import HandoffRefusal from './HandoffRefusal';
import SessionActivity from './SessionActivity';
import SessionHeader from './SessionHeader';
import SessionSettingsDialog from './SessionSettingsDialog';
import SessionStatusLine from './SessionStatusLine';
import { sessionErrorText } from './sessionErrors';
import type { SessionDetail } from './sessionTypes';
import { useHandoff } from './useHandoff';
import { useSessionComposer } from './useSessionComposer';
import { useSessionControls } from './useSessionControls';
import { useSessionDetail } from './useSessions';
import { useSessionStream } from './useSessionStream';
import { useSessionTranscript } from './useSessionTranscript';
import { usePendingMessages } from './usePendingMessages';
import { takeFirstMessage } from '../../lib/chatOutbox';
import { watchChat } from '../../lib/watchedChats';
import { waitingTurns, withoutWaiting } from './waitingTurns';

interface ChatSessionViewProps {
  sessionId: number;
  /** The conversation has a name now, or another one: its tab is named after it. */
  onTitle: (title: string) => void;
}

export default function ChatSessionView({ sessionId, onTitle }: ChatSessionViewProps) {
  const { t } = useTranslation('chat');
  const detail = useSessionDetail(sessionId);
  const title = detail.data?.session.title;
  useEffect(() => {
    if (title) onTitle(title);
    // The callback is made anew at every render; the name is what changes.
  }, [title]);
  if (detail.data) return <Conversation detail={detail.data} refresh={detail.refresh} />;
  if (detail.loading) return <LoadingState />;
  return (
    <div className="chat-unavailable">
      <Notice tone="danger" role="alert" action={<Button size="sm" onClick={detail.refresh}>{t('retry')}</Button>}>
        {detail.error ? sessionErrorText(t, detail.error) : t('loadFailed')}
      </Notice>
    </div>
  );
}

function Conversation({ detail, refresh }: { detail: SessionDetail; refresh: () => void }) {
  const { t } = useTranslation('chat');
  const { session } = detail;
  const confirm = useConfirm();
  const [style] = useTranscriptStyle('bubble');
  const [earlier, setEarlier] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const shown = earlier ?? session.harnessSessionId;
  const { logRef, feed } = useSessionTranscript(shown);
  // A turn that waits for an answer is still going on.
  const running = session.activity === 'running' || session.activity === 'waiting';
  const stream = useSessionStream(session.id, running, refresh);
  const [firstMessage] = useState(() => takeFirstMessage(session.id));
  const composer = useSessionComposer(detail, () => {
    // Accepted: what the hub and the record say is read now, not at the next turn of the clock.
    refresh();
    void feed.readNow();
  });
  const controls = useSessionControls(session.id, refresh);
  const handoff = useHandoff(session, refresh);
  const inCli = session.owner === 'cli';
  const commands = useChatCommands('claude');
  const contextHistory = useMemo(() => deriveContextHistory(feed.entries), [feed.entries]);
  const pending = usePendingMessages(session.id, detail.turns, feed.entries, feed.readNow);
  const recorded = withoutWaiting(feed.entries, earlier === null ? waitingTurns(detail.turns) : []);
  const entries = earlier === null && pending.entries.length > 0 ? [...recorded, ...pending.entries] : recorded;
  const activity = earlier === null
    ? <SessionActivity detail={detail} entries={feed.entries} pending={pending} stream={stream} controls={controls} onSettled={refresh} />
    : undefined;

  const archive = async () => {
    if (await confirm({ title: t('archive'), message: t('archiveMessage'), confirmLabel: t('archive') })) await controls.archive();
  };

  const readOnlyReason = session.archivedAt ? t('readOnly.archived')
    : earlier !== null ? t('readOnly.earlier')
      : session.owner === 'cli' ? t('readOnly.cli')
        : session.problem ? t(`problem.${session.problem}`)
          : session.activity === 'needs_resolution' ? t('readOnly.needsResolution')
            : session.activity === 'unreachable' ? t('readOnly.unreachable') : undefined;

  // So that a question of the conversation in front of the person is not notified as well.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => watchChat(session.id, rootRef.current!), [session.id]);

  return (
    <div className="chat-session" ref={rootRef}>
      <SessionHeader
        detail={detail}
        shown={shown}
        onShow={(id) => setEarlier(id === session.harnessSessionId ? null : id)}
        onSettings={() => setSettingsOpen(true)}
        onArchive={() => void archive()}
        onOpenCli={inCli || session.problem ? undefined : () => void handoff.openCli()}
      />
      <HandoffRefusal handoff={handoff} />
      <TranscriptLog
        ref={logRef}
        entries={entries}
        loading={feed.loading && entries.length === 0}
        notFound={feed.notFound}
        error={feed.error}
        errorDescription={null}
        onRetry={feed.retry}
        older={feed.older}
        style={style}
        agentLabel="CLAUDE"
        thread
        followFooter={[running, session.activity === 'waiting', pending.sending]}
        footer={activity}
        emptyState={activity}
      />
      <ConversationChoice handoff={handoff} />
      <ChatComposer
        readOnlyReason={readOnlyReason}
        readOnlyActions={inCli && !session.archivedAt && earlier === null ? (
          <>
            <Button size="sm" onClick={() => void handoff.openCli()} disabled={handoff.busy}>{t('cli.show')}</Button>
            <Button size="sm" variant="primary" onClick={() => void handoff.backToChat()} loading={handoff.busy}>{t('cli.back')}</Button>
          </>
        ) : undefined}
        draftKey={`session-${session.id}`}
        submit={composer.submit}
        firstMessage={firstMessage ?? undefined}
        upload={composer.upload}
        searchFiles={composer.searchFiles}
        commands={commands}
        contextHistory={contextHistory}
        // After the message is drawn.
        onSent={() => requestAnimationFrame(() => logRef.current?.scrollToBottom('smooth'))}
        thread
        footer={<SessionStatusLine session={session} onOpenSettings={session.archivedAt ? undefined : () => setSettingsOpen(true)} />}
      />
      {settingsOpen && <SessionSettingsDialog session={session} onClose={() => setSettingsOpen(false)} onSaved={() => { setSettingsOpen(false); refresh(); }} />}
    </div>
  );
}
