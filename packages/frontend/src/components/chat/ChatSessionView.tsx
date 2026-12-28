import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { Button } from '../ui';
import ChatComposer from '../transcript/ChatComposer';
import ChatSurface from '../transcript/ChatSurface';
import { headlessCapabilities } from '../transcript/chatCapabilities';
import { deriveContextHistory } from '../transcript/inputHistory';
import { NO_OLDER_ENTRIES } from '../transcript/TranscriptLog';
import type { ProvisionalMessage } from '../transcript/SendingBubble';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import { useChatCommands } from '../transcript/useChatCommands';
import { readSessionSubagent } from '../transcript/readTranscript';
import { SubagentLinkContext } from '../transcript/subagentLink';
import { useSubagents } from '../transcript/useSubagents';
import { useSubagentView } from '../transcript/useSubagentView';
import type { TranscriptSource } from '../transcript/useTranscriptFeed';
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
  const tabTitle = detail.data ? detail.data.session.title ?? t('untitled', { number: detail.data.session.number }) : null;
  useEffect(() => {
    if (tabTitle !== null) onTitle(tabTitle);
    // The callback is made anew at every render; the name is what changes.
  }, [tabTitle]);
  if (detail.data) return <Conversation detail={detail.data} refresh={detail.refresh} />;
  if (detail.loading) {
    return (
      <ChatSurface
        log={{ entries: [], loading: true, notFound: false, error: null, older: NO_OLDER_ENTRIES, agentLabel: '' }}
      />
    );
  }
  return (
    <ChatSurface
      log={{
        entries: [],
        loading: false,
        notFound: false,
        error: detail.error ? sessionErrorText(t, detail.error) : t('loadFailed'),
        errorAction: <Button size="sm" onClick={detail.refresh}>{t('retry')}</Button>,
        older: NO_OLDER_ENTRIES,
        agentLabel: '',
      }}
    />
  );
}

function pendingText(entry: TranscriptEntry): string {
  return entry.blocks
    .filter((block): block is Extract<TranscriptEntry['blocks'][number], { kind: 'text' }> => block.kind === 'text')
    .map((block) => block.text)
    .join('\n');
}

function Conversation({ detail, refresh }: { detail: SessionDetail; refresh: () => void }) {
  const { t } = useTranslation('chat');
  const { t: tTranscript } = useTranslation('transcript');
  const { session } = detail;
  const confirm = useConfirm();
  const capabilities = headlessCapabilities(session.owner);
  const [earlier, setEarlier] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const shown = earlier ?? session.harnessSessionId;
  const fetchSubagents = useCallback(() => callApiWithStatus('GET /api/sessions/:id/subagents', { params: { id: String(session.id) } }), [session.id]);
  // The hub reads the subagents of the current conversation only: an earlier one shows none.
  const subagents = useSubagents({ fetchList: fetchSubagents, sessionId: session.harnessSessionId, enabled: earlier === null, onParentChanged: refresh });
  const { logRef, feed } = useSessionTranscript(shown, subagents.selected !== null);
  // A turn that waits for an answer is still going on.
  const running = session.activity === 'running' || session.activity === 'waiting';
  const stream = useSessionStream(session.id, running, refresh);
  const composer = useSessionComposer(detail, () => {
    // Accepted: what the hub and the record say is read now, not at the next turn of the clock.
    refresh();
    void feed.readNow();
  });
  const controls = useSessionControls(session.id, refresh);
  const handoff = useHandoff(session, refresh);
  const inCli = capabilities.handoff === 'to_chat';
  const commands = useChatCommands('claude');
  const contextHistory = useMemo(() => deriveContextHistory(feed.entries), [feed.entries]);
  const pending = usePendingMessages(session.id, detail.turns, feed.entries, feed.readNow);
  const entries = withoutWaiting(feed.entries, earlier === null ? waitingTurns(detail.turns) : []);
  const provisional: readonly ProvisionalMessage[] = earlier === null
    ? pending.entries.map((entry) => ({
      key: entry.uuid,
      text: pendingText(entry),
      quiet: entry.uuid !== pending.sendingEntryId,
    }))
    : [];
  const activity = earlier === null
    ? <SessionActivity detail={detail} entries={feed.entries} pending={pending} stream={stream} controls={controls} onSettled={refresh} capabilities={capabilities} />
    : undefined;

  const archive = async () => {
    if (await confirm({ title: t('archive'), message: t('archiveMessage'), confirmLabel: t('archive') })) await controls.archive();
  };

  const readOnlyReason = session.archivedAt ? t('readOnly.archived')
    : earlier !== null ? t('readOnly.earlier')
      : inCli ? t('readOnly.cli')
        : session.problem ? t(`problem.${session.problem}`)
          : session.activity === 'needs_resolution' ? t('readOnly.needsResolution')
            : session.activity === 'unreachable' ? t('readOnly.unreachable') : undefined;

  // Made anew when `/clear` gives the conversation another one: the path is the same, what is read is not.
  const sourceFor = useCallback((agentId: string): TranscriptSource => ({
    read: <T,>(query: string) => readSessionSubagent<T>(`/sessions/${session.id}/subagents/${encodeURIComponent(agentId)}/entries?${query}`),
  }), [session.id, session.harnessSessionId]);
  const subagentView = useSubagentView({
    subagents,
    sourceFor,
    waiting: session.activity === 'waiting',
    composer: (draftKey) => (
      <ChatComposer
        readOnlyReason={tTranscript('subagents.readOnly')}
        draftKey={`session-${session.id}-${draftKey}`}
        submit={composer.submit}
        upload={composer.upload}
        commands={commands}
        contextHistory={[]}
        onSent={() => {}}
      />
    ),
  });

  // So that a question of the conversation in front of the person is not notified as well.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => watchChat(session.id, bodyRef.current!), [session.id]);

  return (
    <SubagentLinkContext value={subagentView.openerFor}>
      <ChatSurface
        bodyRef={bodyRef}
        cover={subagentView.cover}
        header={(
          <SessionHeader
            detail={detail}
            shown={shown}
            onShow={(id) => setEarlier(id === session.harnessSessionId ? null : id)}
            onSettings={() => setSettingsOpen(true)}
            onArchive={() => void archive()}
            onOpenCli={inCli || session.problem ? undefined : () => void handoff.openCli()}
            capabilities={capabilities}
            subagents={subagentView.menu}
          />
        )}
        notice={<HandoffRefusal handoff={handoff} />}
        log={{
          ref: logRef,
          entries,
          loading: feed.loading && entries.length === 0 && provisional.length === 0,
          notFound: feed.notFound,
          error: feed.error,
          errorDescription: null,
          onRetry: feed.retry,
          older: feed.older,
          agentLabel: 'CLAUDE',
          provisional,
          followFooter: [running, session.activity === 'waiting', pending.sending],
          footer: activity,
          emptyState: activity,
        }}
        afterLog={<ConversationChoice handoff={handoff} />}
        composer={(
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
            refusal={composer.refusal}
            upload={composer.upload}
            searchFiles={composer.searchFiles}
            commands={commands}
            contextHistory={contextHistory}
            // After the message is drawn.
            onSent={() => requestAnimationFrame(() => logRef.current?.scrollToBottom('smooth'))}
            footer={<SessionStatusLine session={session} onOpenSettings={session.archivedAt ? undefined : () => setSettingsOpen(true)} />}
          />
        )}
      >
        {settingsOpen && <SessionSettingsDialog session={session} onClose={() => setSettingsOpen(false)} onSaved={() => { setSettingsOpen(false); refresh(); }} />}
      </ChatSurface>
    </SubagentLinkContext>
  );
}
