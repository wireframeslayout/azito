import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatWindowId, stripReferenceBlock } from '@azito/shared';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { useConfirm } from '../../hooks/useConfirm';
import { useMessagingView } from '../messages/panel/useMessagingView';
import { Button, Notice } from '../ui';
import ChatComposer from '../transcript/ChatComposer';
import ChatSurface from '../transcript/ChatSurface';
import WaitingBand from '../transcript/WaitingBand';
import { headlessCapabilities } from '../transcript/chatCapabilities';
import { deriveContextHistory } from '../transcript/inputHistory';
import { NO_OLDER_ENTRIES } from '../transcript/TranscriptLog';
import type { ProvisionalMessage } from '../transcript/SendingBubble';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import { readSessionSubagent } from '../transcript/readTranscript';
import { MediaScopeContext } from '../transcript/mediaScope';
import { SubagentLinkContext } from '../transcript/subagentLink';
import { useSubagents } from '../transcript/useSubagents';
import { useSubagentView } from '../transcript/useSubagentView';
import type { TranscriptSource } from '../transcript/useTranscriptFeed';
import { ConversationChoice } from './ConversationChoice';
import { giveBack, sessionDraftKey } from '../transcript/composerDraftStore';
import ForkDialog from './ForkDialog';
import HandoffRefusal from './HandoffRefusal';
import SessionActivity from './SessionActivity';
import SessionHeader from './SessionHeader';
import SessionSchedules from './SessionSchedules';
import SessionSettingsDialog from './SessionSettingsDialog';
import SessionStatusLine from './SessionStatusLine';
import { sessionErrorText } from './sessionErrors';
import type { SessionDetail } from './sessionTypes';
import { useFork } from './useFork';
import { useForkView } from './useForkView';
import { useHandoff } from './useHandoff';
import { useSessionComposer } from './useSessionComposer';
import { useStrandedDrafts } from './useStrandedDrafts';
import { useSessionControls } from './useSessionControls';
import { useSessionDetail } from './useSessions';
import { useSessionStream } from './useSessionStream';
import { useSessionTranscript } from './useSessionTranscript';
import { useStopSchedules } from './useStopSchedules';
import { useFocusAfter } from './useFocusAfter';
import { scheduleName, scheduleWarning } from './scheduleWarning';
import { usePendingMessages } from './usePendingMessages';
import { watchChat } from '../../lib/watchedChats';
import { waitingTurns, withoutWaiting } from './waitingTurns';
import { placeMessages, replaceNotices } from '../messages/inline/placeMessages';
import { useInlineMessages } from '../messages/inline/useInlineMessages';
import { ThreadMarksContext } from './marks/threadMarksContext';
import { useMarkedEntries } from './marks/useMarkedEntries';

/** Why a conversation's text cannot be read. */
const WORDED_FAILURES: ReadonlySet<string> = new Set([
  'agent_unreachable', 'agent_outdated', 'agent_bad_response', 'transcript_unreadable', 'unsupported_server', 'conversation_missing',
]);

interface ChatSessionViewProps {
  sessionId: number;
  /** Whether the containing tab is drawn; omitted callers keep reading and receiving as before. */
  isVisible?: boolean;
  /** The conversation has a name now, or another one: its tab is named after it. */
  onTitle: (title: string) => void;
  /** Opens another conversation: the source of a fork, or one forked from this one. */
  onOpenSession: (sessionId: number, title: string | null) => void;
  /** The name of the thread it is shown under, if any. */
  threadTitle?: string;
  /** Under a thread with no row of conversations: the heading says how the conversation stands. */
  showsState?: boolean;
  /** Shown where one writes, instead of the input: nothing can be written to the conversation from here. */
  inPlaceOfInput?: ReactNode;
}

export default function ChatSessionView({ sessionId, isVisible = true, onTitle, onOpenSession, threadTitle, showsState, inPlaceOfInput }: ChatSessionViewProps) {
  const { t } = useTranslation('chat');
  const detail = useSessionDetail(sessionId);
  const tabTitle = detail.data ? detail.data.session.title ?? t('untitled', { number: detail.data.session.number }) : null;
  useEffect(() => {
    if (tabTitle !== null) onTitle(tabTitle);
    // The callback is made anew at every render; the name is what changes.
  }, [tabTitle]);
  if (detail.data) return <Conversation detail={detail.data} refresh={detail.refresh} onOpen={onOpenSession} isVisible={isVisible} threadTitle={threadTitle} showsState={showsState} inPlaceOfInput={inPlaceOfInput} />;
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
  return stripReferenceBlock(entry.blocks
    .filter((block): block is Extract<TranscriptEntry['blocks'][number], { kind: 'text' }> => block.kind === 'text')
    .map((block) => block.text)
    .join('\n'));
}

function Conversation({ detail, refresh, onOpen, isVisible, threadTitle, showsState, inPlaceOfInput }: {
  detail: SessionDetail;
  refresh: () => void;
  onOpen: ChatSessionViewProps['onOpenSession'];
  isVisible: boolean;
  threadTitle?: string;
  showsState?: boolean;
  inPlaceOfInput?: ReactNode;
}) {
  const { t } = useTranslation('chat');
  const { t: tTranscript } = useTranslation('transcript');
  const { session } = detail;
  const confirm = useConfirm();
  const capabilities = headlessCapabilities(session.owner, session.hasTerminal);
  const [earlier, setEarlier] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const shown = earlier ?? session.harnessSessionId;
  const fetchSubagents = useCallback(() => callApiWithStatus('GET /api/sessions/:id/subagents', { params: { id: String(session.id) } }), [session.id]);
  // The hub reads the subagents of the current conversation only: an earlier one shows none.
  const subagents = useSubagents({ fetchList: fetchSubagents, sessionId: session.harnessSessionId, enabled: earlier === null, isVisible, onParentChanged: refresh });
  const { logRef, feed, failure } = useSessionTranscript(session.id, shown, subagents.selected !== null || !isVisible);
  // A turn that waits for an answer is still going on.
  const running = session.activity === 'running' || session.activity === 'waiting';
  const stream = useSessionStream(session.id, running, refresh, isVisible);
  const composer = useSessionComposer(detail, () => {
    // Accepted: what the hub and the record say is read now, not at the next turn of the clock.
    refresh();
    void feed.readNow();
  });
  const controls = useSessionControls(session.id, refresh);
  const handoff = useHandoff(session, refresh);
  const inCli = capabilities.handoff === 'to_chat';
  const pending = usePendingMessages(session.id, detail.turns, feed.entries, feed.readNow);
  const draftKey = sessionDraftKey(session.id);
  useStrandedDrafts(session);
  const menuRef = useRef<HTMLDivElement>(null);
  // The "…" of the conversation, or of its thread where that holds the rows: where the focus goes when what had it is gone.
  const focusHome = useCallback(() => menuRef.current?.querySelector('button') ?? null, []);
  // Asking back from the CLI takes away the button that was pressed. Only for one asked here: a CLI ended elsewhere moves nothing.
  useFocusAfter(handoff.returning, focusHome);
  const messaging = useMessagingView({ number: formatWindowId(session.number), changeSignal: feed.entries.at(-1)?.uuid ?? null, menuRef });
  const fork = useFork(session.id);
  const forkView = useForkView({
    detail,
    shown,
    entries: feed.entries,
    logRef,
    allowFork: capabilities.fork && !inCli && !session.archivedAt && !session.problem && earlier === null,
    onFork: fork.open,
    onOpen,
  });
  // The log and the history show messages between conversations as rows; everything else counts the record as it is.
  const inherited = forkView.fork?.folded?.entries;
  const onScreen = useMemo(() => (inherited ? [...inherited, ...feed.entries] : feed.entries), [inherited, feed.entries]);
  const messages = useInlineMessages(session.number, onScreen, { paused: subagents.selected !== null });
  // Kept while its inputs are: an answer that streams draws the footer many times a second, not the entries.
  const recorded = useMemo(
    () => withoutWaiting(forkView.entries, earlier === null ? waitingTurns(detail.turns) : []),
    [forkView.entries, detail.turns, earlier],
  );
  const withMessages = useMemo(() => placeMessages(recorded, messages, { closed: earlier !== null }), [recorded, messages, earlier]);
  const threadMarks = useContext(ThreadMarksContext);
  const entries = useMarkedEntries(withMessages, threadMarks?.marks ?? null, session.id, { closed: earlier !== null, running });
  const shownInherited = useMemo(() => inherited && replaceNotices(inherited, messages), [inherited, messages]);
  const shownFork = forkView.fork?.folded && shownInherited
    ? { ...forkView.fork, folded: { ...forkView.fork.folded, entries: shownInherited } }
    : forkView.fork;
  const contextHistory = useMemo(() => deriveContextHistory(replaceNotices(feed.entries, messages)), [feed.entries, messages]);
  const actions = capabilities.fork ? [{
    name: 'fork',
    description: t('fork.command'),
    run: (name: string) => {
      if (forkView.lastReply === null) return t('fork.noReply');
      fork.open(forkView.lastReply, name);
      return null;
    },
  }] : undefined;
  const provisional: readonly ProvisionalMessage[] = earlier === null
    ? pending.entries.map((entry) => ({
      key: entry.uuid,
      text: pendingText(entry),
      quiet: entry.uuid !== pending.sendingEntryId,
    }))
    : [];
  // Worded here; any other refusal is shown in the hub's own sentence.
  const failureText = failure !== null && WORDED_FAILURES.has(failure) ? t(`transcriptFailure.${failure}`, { server: session.serverName }) : null;
  const missing = failure === 'conversation_missing';

  const archive = async () => {
    const scheduled = session.schedules.length > 0 || session.schedulesUnknown;
    const names = session.schedules.map(scheduleName);
    const label = t(threadTitle === undefined ? 'archive' : 'archiveThisConversation');
    const ask = (message: string) => confirm({ title: label, message, confirmLabel: label });
    const message = scheduled ? `${t('archiveMessage')}\n\n${scheduleWarning(t, 'archive', names)}` : t('archiveMessage');
    if (!await ask(message)) return;
    // The hub refuses when something was scheduled since the screen was drawn.
    await controls.archive(scheduled, (now) => ask(scheduleWarning(t, 'archive', now)));
  };

  const readOnlyReason = session.archivedAt ? t('readOnly.archived')
    : earlier !== null ? t('readOnly.earlier')
      : inCli ? t('readOnly.cli')
        : session.problem ? t(`problem.${session.problem}`)
          : session.activity === 'needs_resolution' ? t('readOnly.needsResolution')
            : session.activity === 'unreachable' ? t('readOnly.unreachable') : undefined;
  const stopSchedules = useStopSchedules(detail, pending, Boolean(readOnlyReason), composer.send);
  const activity = earlier === null
    ? (
      <SessionActivity
        detail={detail} entries={feed.entries} pending={pending} stream={stream} controls={controls} onSettled={refresh}
        capabilities={capabilities} stopSchedules={stopSchedules}
      />
    )
    : undefined;

  // Made anew when `/clear` gives the conversation another one: the path is the same, what is read is not.
  const sourceFor = useCallback((agentId: string): TranscriptSource => ({
    read: <T,>(query: string) => readSessionSubagent<T>(`/sessions/${session.id}/subagents/${encodeURIComponent(agentId)}/entries?${query}`),
  }), [session.id, session.harnessSessionId]);
  const subagentView = useSubagentView({
    subagents,
    sourceFor,
    isVisible,
    waiting: session.activity === 'waiting',
    composer: (draftKey) => (
      <ChatComposer
        readOnlyReason={tTranscript('subagents.readOnly')}
        draftKey={`session-${session.id}-${draftKey}`}
        submit={composer.submit}
        upload={composer.upload}
        contextHistory={[]}
        onSent={() => {}}
      />
    ),
  });

  // So that a question of the conversation in front of the person is not notified as well.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => watchChat(session.id, bodyRef.current!), [session.id]);

  const mediaScope = useMemo(() => ({ scope: 'session' as const, id: session.id }), [session.id]);

  return (
    <MediaScopeContext value={mediaScope}>
      <SubagentLinkContext value={subagentView.openerFor}>
        <ChatSurface
          conversationKey={`session:${session.id}:${shown}`}
          isVisible={isVisible}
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
              subagents={subagentView.panel}
              messages={messaging.panel}
              messagingItem={messaging.menuItem}
              menuRef={menuRef}
              threadTitle={threadTitle}
              showsState={showsState}
            />
          )}
          notice={(
            <>
              <HandoffRefusal handoff={handoff} />
              {/* The card that answers is under the current conversation: an earlier record only says so. */}
              {earlier !== null && (
                <WaitingBand
                  waiting={!inCli && session.activity === 'waiting'}
                  label={t('conversations.waiting')}
                  action={t('conversations.goToCurrent')}
                  onGo={() => {
                    setEarlier(null);
                    // The button goes with the band: the keyboard goes to the conversation's heading.
                    bodyRef.current!.closest('.chat-session')?.querySelector<HTMLElement>('[data-chat-focus-fallback]')?.focus();
                  }}
                />
              )}
              {!inCli && !session.archivedAt && <SessionSchedules session={session} stop={stopSchedules} />}
              {/* What is on screen stays; only what follows it cannot be read. */}
              {failureText && !feed.loading && !feed.error && !feed.notFound && (
                <div className="chat-refusal"><Notice tone="warning">{failureText}</Notice></div>
              )}
            </>
          )}
          log={{
            ref: logRef,
            entries,
            loading: feed.loading && entries.length === 0 && provisional.length === 0,
            fork: shownFork,
            replyActions: forkView.replyActions,
            notFound: feed.notFound,
            notFoundTitle: missing ? t('transcriptMissing.title') : undefined,
            notFoundDescription: missing ? t('transcriptMissing.description') : undefined,
            notFoundAction: missing ? <Button size="sm" onClick={feed.retry}>{t('retry')}</Button> : undefined,
            error: feed.error,
            errorDescription: failureText,
            onRetry: feed.retry,
            older: feed.older,
            agentLabel: 'CLAUDE',
            mediaUnsupported: feed.mediaUnsupported,
            provisional,
            followFooter: [running, session.activity === 'waiting', pending.sending],
            footer: activity,
            emptyState: activity,
          }}
          afterLog={<ConversationChoice handoff={handoff} />}
          composer={inPlaceOfInput ?? (
            <ChatComposer
              readOnlyReason={readOnlyReason}
              readOnlyActions={inCli && !session.archivedAt && earlier === null ? (
                <>
                  {session.hasTerminal && <Button size="sm" onClick={() => void handoff.openCli()} disabled={handoff.busy}>{t('cli.show')}</Button>}
                  <Button size="sm" variant="primary" onClick={() => void handoff.backToChat()} loading={handoff.busy}>{t('cli.back')}</Button>
                </>
              ) : undefined}
              draftKey={draftKey}
              actions={actions}
              self={{ sessionId: session.id }}
              submit={composer.submit}
              refusal={composer.refusal}
              upload={composer.upload}
              searchFiles={composer.searchFiles}
              inputTarget={{ sessionId: session.id }}
              contextHistory={contextHistory}
              // After the message is drawn.
              onSent={() => requestAnimationFrame(() => logRef.current?.scrollToBottom('smooth'))}
              footer={<SessionStatusLine session={session} onOpenSettings={session.archivedAt ? undefined : () => setSettingsOpen(true)} />}
            />
          )}
        >
          {fork.target && (
            <ForkDialog
              session={session}
              name={fork.target.name}
              sending={fork.sending}
              submit={fork.submit}
              onClose={() => {
                // What was written to ask for this goes back into the input, in front of what was written since.
                if (fork.target?.name) giveBack(draftKey, [`/fork ${fork.target.name}`]);
                fork.close();
              }}
              onForked={(made) => { fork.close(); refresh(); onOpen(made.id, made.title); }}
              onOpenMade={(made) => { fork.close(); refresh(); onOpen(made, null); }}
            />
          )}
          {messaging.dialog}
          {settingsOpen && <SessionSettingsDialog session={session} onClose={() => setSettingsOpen(false)} onSaved={() => { setSettingsOpen(false); refresh(); }} fallbackFocusTo={focusHome} />}
        </ChatSurface>
      </SubagentLinkContext>
    </MediaScopeContext>
  );
}
