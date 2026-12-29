import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useConversationDirectory } from '../../../hooks/useConversationDirectory';
import { formatRelativeTime } from '../../../utils/time';
import { isNearBottom } from '../../transcript/scrollFollow';
import { Button } from '../../ui/Button';
import { CompactState } from '../../ui/EmptyState';
import { LoadingState } from '../../ui/LoadingState';
import { ToolbarButton } from '../../ui/ToolbarButton';
import { MessageState } from '../MessageState';
import { latestOnly } from './latestOnly';
import type { ConversationMessage, MessagePeerSummary } from './types';
import { withTimeout } from './withTimeout';

const INTERVAL_MS = 10_000;
/** What `GET /api/messages` answers at most. */
const THREAD_LIMIT = 100;

/** The exchange with one conversation, oldest first; read again every 10 seconds and when a new message is counted. */
function useThread(number: string, peer: string, lastId: string) {
  const [thread, setThread] = useState<{ messages: ConversationMessage[] | null; failed: boolean }>({ messages: null, failed: false });
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // One request at a time, so that an answer slower than the interval is not dropped for the next.
  const load = useMemo(() => latestOnly(async () => {
    const answer = await withTimeout((signal) => callApiWithStatus('GET /api/messages', { query: { number, with: peer } }, { signal }))
      .catch(() => null);
    const body = answer?.status === 200 ? answer.body as ConversationMessage[] : null;
    // The hub answers newest first; reversed, messages of the same second keep the order they were written in.
    setThread((before) => (body ? { messages: [...body].reverse(), failed: false } : { ...before, failed: true }));
  }), [number, peer]);
  const loadShown = useCallback(() => { void load(() => mounted.current && document.visibilityState !== 'hidden'); }, [load]);
  useEffect(loadShown, [loadShown, lastId]);
  useEffect(() => {
    const timer = setInterval(loadShown, INTERVAL_MS);
    document.addEventListener('visibilitychange', loadShown);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', loadShown);
    };
  }, [loadShown]);
  const retry = () => {
    setThread((before) => ({ ...before, failed: false }));
    void load(() => mounted.current);
  };
  return { ...thread, retry };
}

interface MessageThreadProps {
  number: string;
  peer: MessagePeerSummary;
  /** The peer's number and harness, as the list words them. */
  about: string;
  onBack: () => void;
  onClose: () => void;
}

export default function MessageThread({ number, peer, about, onBack, onClose }: MessageThreadProps) {
  const { t, i18n } = useTranslation('chat');
  const { messages, failed, retry } = useThread(number, peer.number, peer.last.id);
  const directory = useConversationDirectory();
  const peerNumber = Number(peer.number.slice(2));
  const entry = peer.exists ? directory?.find(peerNumber) : null;
  const view = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  useEffect(() => { view.current?.querySelector('button')?.focus(); }, []);
  useEffect(() => {
    if (peer.exists && directory?.loaded && !directory.find(peerNumber)) directory.lookFor(peerNumber);
  }, [peer.exists, peerNumber, directory]);
  // Followed only by one who is at the end; reading further up, the place stays.
  useLayoutEffect(() => {
    if (following.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages]);

  return (
    <div ref={view} className="messages-view">
      <div className="messages-head">
        <ToolbarButton icon="arrow-left" label={t('messaging.back')} onClick={onBack} />
        <h3 className="messages-title">
          <span className="messages-peer-name">{peer.name}</span>
          <span className="messages-peer-about">{about}</span>
        </h3>
        {entry && <Button size="sm" onClick={() => { onClose(); directory!.open(entry); }}>{t('messaging.openConversation')}</Button>}
      </div>
      {failed && messages && (
        <p className="messages-stale" role="status">
          {t('messaging.stale')} <Button size="sm" variant="ghost" onClick={retry}>{t('retry')}</Button>
        </p>
      )}
      <div
        ref={scroll}
        className="messages-scroll"
        tabIndex={0}
        aria-label={t('messaging.thread', { name: peer.name })}
        role="region"
        onScroll={(event) => { following.current = isNearBottom(event.currentTarget); }}
      >
        {!messages && !failed && <LoadingState />}
        {!messages && failed && (
          <CompactState icon="warning" tone="warning" title={t('messaging.loadFailed')} action={<Button size="sm" onClick={retry}>{t('retry')}</Button>} />
        )}
        {messages?.length === 0 && <CompactState icon="link" title={t('messaging.empty')} />}
        {messages?.length === THREAD_LIMIT && <p className="messages-limit">{t('messaging.limit', { count: THREAD_LIMIT })}</p>}
        {messages && messages.length > 0 && (
          <ol className="messages-thread">
            {messages.map((message) => (
              <li key={message.id} className={`messages-bubble ${message.direction === 'out' ? 'is-out raised-surface' : 'is-in'}`}>
                <span className="messages-bubble-meta">
                  {message.direction === 'out' ? t('messaging.sent') : t('messaging.received')}
                  {' ・ '}
                  <time dateTime={`${message.createdAt.replace(' ', 'T')}Z`}>{formatRelativeTime(message.createdAt, i18n.language)}</time>
                </span>
                <p className="messages-bubble-text">{message.text}</p>
                <span className="messages-state">
                  <MessageState state={message.state} reason={message.reason} />
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
