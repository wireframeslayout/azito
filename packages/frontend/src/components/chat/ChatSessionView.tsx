import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { Button, LoadingState, Notice } from '../ui';
import ChatComposer from '../transcript/ChatComposer';
import { deriveContextHistory } from '../transcript/inputHistory';
import TranscriptLog from '../transcript/TranscriptLog';
import { useChatCommands } from '../transcript/useChatCommands';
import { useTranscriptStyle } from '../transcript/transcriptStyle';
import SessionActivity from './SessionActivity';
import SessionHeader from './SessionHeader';
import SessionSettingsDialog from './SessionSettingsDialog';
import SessionStatusLine from './SessionStatusLine';
import { sessionErrorText } from './sessionErrors';
import type { SessionDetail } from './sessionTypes';
import { useSessionComposer } from './useSessionComposer';
import { useSessionControls } from './useSessionControls';
import { useSessionDetail } from './useSessions';
import { useSessionStream } from './useSessionStream';
import { useSessionTranscript } from './useSessionTranscript';

export default function ChatSessionView({ sessionId }: { sessionId: number }) {
  const { t } = useTranslation('chat');
  const detail = useSessionDetail(sessionId);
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
  const [style] = useTranscriptStyle();
  const [earlier, setEarlier] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const shown = earlier ?? session.harnessSessionId;
  const { logRef, feed } = useSessionTranscript(shown);
  const running = session.activity === 'running';
  const streaming = useSessionStream(session.id, running);
  const sentTexts = useRef(new Map<string, string>()).current;
  const composer = useSessionComposer(session, (id, text) => {
    sentTexts.set(id, text);
    refresh();
    logRef.current?.scrollToBottom('smooth');
  });
  const controls = useSessionControls(session.id, refresh);
  const commands = useChatCommands('claude');
  const contextHistory = useMemo(() => deriveContextHistory(feed.entries), [feed.entries]);

  const archive = async () => {
    if (await confirm({ title: t('archive'), message: t('archiveMessage'), confirmLabel: t('archive') })) await controls.archive();
  };

  const readOnlyReason = session.archivedAt ? t('readOnly.archived')
    : earlier !== null ? t('readOnly.earlier')
      : session.owner === 'cli' ? t('readOnly.cli')
        : session.problem ? t(`problem.${session.problem}`)
          : session.activity === 'needs_resolution' ? t('readOnly.needsResolution') : undefined;

  return (
    <div className="chat-session">
      <SessionHeader
        detail={detail}
        shown={shown}
        onShow={(id) => setEarlier(id === session.harnessSessionId ? null : id)}
        onSettings={() => setSettingsOpen(true)}
        onArchive={() => void archive()}
      />
      <TranscriptLog
        ref={logRef}
        entries={feed.entries}
        loading={feed.loading}
        notFound={feed.notFound}
        error={feed.error}
        errorDescription={null}
        onRetry={feed.retry}
        older={feed.older}
        style={style}
        agentLabel="CLAUDE"
        followFooter={[running]}
        footer={earlier === null ? <SessionActivity detail={detail} entries={feed.entries} streaming={streaming} sentTexts={sentTexts} controls={controls} /> : undefined}
        emptyState={earlier === null ? <SessionActivity detail={detail} entries={feed.entries} streaming={streaming} sentTexts={sentTexts} controls={controls} /> : undefined}
      />
      <ChatComposer
        readOnlyReason={readOnlyReason}
        draftKey={`session-${session.id}`}
        send={composer.send}
        upload={composer.upload}
        searchFiles={composer.searchFiles}
        commands={commands}
        contextHistory={contextHistory}
        onSent={() => logRef.current?.scrollToBottom('smooth')}
        footer={<SessionStatusLine session={session} />}
      />
      {settingsOpen && <SessionSettingsDialog session={session} onClose={() => setSettingsOpen(false)} onSaved={() => { setSettingsOpen(false); refresh(); }} />}
    </div>
  );
}
