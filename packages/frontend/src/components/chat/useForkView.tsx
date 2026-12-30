import { useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import ForkDivider from '../transcript/ForkDivider';
import type { ReplyActionsModel } from '../transcript/ReplyActions';
import { readSessionTranscript } from '../transcript/readTranscript';
import type { TranscriptFork, TranscriptLogHandle } from '../transcript/TranscriptLog';
import type { ReadSessionBeforeResult, ReadSessionResult, TranscriptEntry } from '../transcript/transcriptTypes';
import { useTranscriptFeed, type TranscriptSource, type TranscriptViewHandle } from '../transcript/useTranscriptFeed';
import type { SessionDetail } from './sessionTypes';

const NOTHING: ReadSessionResult = { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false };
const noop = () => {};

/** The conversation a fork was made from, as it is asked for. */
interface ForkOrigin {
  sessionId: number;
  conversationId: string;
}

/** The source conversation up to the reply a fork was made from: the end of the source is cut there. */
function historySource(origin: ForkOrigin | null, entryUuid: string): TranscriptSource {
  const read = <T,>(query: string) => readSessionTranscript<T>(
    `/sessions/${origin!.sessionId}/transcript?conversation=${encodeURIComponent(origin!.conversationId)}${query && `&${query}`}`,
  );
  const upTo = async (): Promise<{ status: number; body: unknown }> => {
    let { status, body } = await read<ReadSessionResult>('');
    if (status !== 200) return { status, body };
    let { entries, startOffset, hasOlder } = body;
    while (!entries.some((entry) => entry.uuid === entryUuid) && hasOlder) {
      const older = await read<ReadSessionBeforeResult>(`before=${startOffset}`);
      if (older.status !== 200) return older;
      entries = [...older.body.entries, ...entries];
      hasOlder = older.body.hasOlder && older.body.prevOffset < startOffset;
      startOffset = older.body.prevOffset;
    }
    const at = entries.findIndex((entry) => entry.uuid === entryUuid);
    if (at < 0) return { status: 404, body: { error: 'reply_not_found' } };
    return { status: 200, body: { ...NOTHING, entries: entries.slice(0, at + 1), startOffset, hasOlder } };
  };
  return {
    read: async <T,>(query: string) => {
      if (origin === null || query.startsWith('offset=')) return { status: 200, body: NOTHING as T };
      return (query === '' ? await upTo() : await read<T>(query)) as { status: number; body: T };
    },
  };
}

interface ForkViewInput {
  detail: SessionDetail;
  /** The conversation on screen, and its entries as read. */
  shown: string;
  entries: TranscriptEntry[];
  logRef: RefObject<TranscriptLogHandle | null>;
  /** Whether a finished reply may be forked from now (not: read only, archived, stopped). */
  allowFork: boolean;
  onFork: (entryUuid: string) => void;
  onOpen: (sessionId: number, title: string | null) => void;
}

/**
 * What forking adds to a conversation on screen: what a fork took over and the line under it, and what each finished reply
 * offers. Until its first message a fork has no file, so what it takes over is read from the source.
 */
export function useForkView({ detail, shown, entries, logRef, allowFork, onFork, onOpen }: ForkViewInput) {
  const { t } = useTranslation('chat');
  const { session } = detail;
  const from = session.forkedFrom?.conversationId === shown ? session.forkedFrom : null;
  const at = from ? entries.findIndex((entry) => entry.uuid === from.entryUuid) : -1;
  // Not there, and not yet seen to be: what the file holds so far may be only a part of what is taken over.
  const unwritten = from !== null && from.pending && at < 0;
  const [opened, setOpened] = useState(false);
  // Read when it is unfolded. Also as soon as the file holds something: what of it was taken over is told apart by the source.
  const needsSource = unwritten && (opened || entries.length > 0);
  // With the source's row gone there is nothing to ask for: what it said is shown once the fork has its own file.
  const originId = needsSource ? from.sessionId : null;
  const source = useMemo(
    () => historySource(originId === null ? null : { sessionId: originId, conversationId: from!.sourceConversationId }, from?.entryUuid ?? ''),
    [originId, from?.sourceConversationId, from?.entryUuid],
  );
  // The log keeps its place when older entries of the source are put in front; nothing else of this feed moves it.
  const historyView = useRef<TranscriptViewHandle>({ reset: noop, showEnd: noop, appended: noop, keepPlace: () => logRef.current?.keepPlace() });
  const history = useTranscriptFeed(source, historyView, noop);

  const split = useMemo(() => {
    if (!from) return { inherited: null, own: entries };
    if (at >= 0) return { inherited: entries.slice(0, at + 1), own: entries.slice(at + 1) };
    // Further up than what was read: everything read came after it.
    if (!unwritten) return { inherited: null, own: entries };
    const taken = new Set(history.entries.map((entry) => entry.uuid));
    return { inherited: history.entries, own: entries.filter((entry) => !taken.has(entry.uuid)) };
  }, [from !== null, at, unwritten, entries, history.entries]);

  let fork: TranscriptFork | undefined;
  if (from) {
    const name = from.title ?? t('untitled', { number: from.number });
    const unread = needsSource && (history.notFound || history.error !== null);
    // Compared, not negated: a hub put back to v0.15.0-rc.1 sends none to a screen still open.
    const note = from.carried === false ? t('fork.notCarried')
      : unread ? t('fork.historyFailed')
      : from.state === 'archived' ? t('fork.sourceArchived')
        : from.state === 'deleted' ? t('fork.sourceDeleted') : undefined;
    const { sessionId } = from;
    fork = {
      folded: split.inherited && {
        entries: split.inherited,
        older: unwritten ? history.older : undefined,
        loading: needsSource && history.loading,
        onOpen: unwritten ? () => setOpened(true) : undefined,
        // Read from the source: its pictures are asked of the source too.
        mediaScope: originId === null || !unwritten ? undefined : { scope: 'session', id: originId },
      },
      divider: (
        <ForkDivider
          label={t('fork.from', { name })}
          note={note}
          action={sessionId === null ? undefined : { label: t('fork.openSource'), onClick: () => onOpen(sessionId, from.title) }}
        />
      ),
    };
  }

  // A fork that has taken nothing over yet has no reply of its own file to be forked from.
  const canFork = allowFork && !(from?.pending && entries.length === 0);
  const calls = useRef({ onFork, onOpen });
  calls.current = { onFork, onOpen };
  // Its identity decides when every entry is drawn again: it changes only with what it would answer.
  const forksKey = JSON.stringify(detail.forks);
  const replyActions = useMemo(() => (uuid: string): ReplyActionsModel => ({
    onFork: canFork ? () => calls.current.onFork(uuid) : undefined,
    forks: detail.forks.filter((made) => made.entryUuid === uuid).map((made) => ({
      key: made.sessionId,
      label: made.title ?? t('untitled', { number: made.number }),
      note: made.archived ? t('archived') : undefined,
      onOpen: () => calls.current.onOpen(made.sessionId, made.title),
    })),
  }), [canFork, forksKey, t]);

  const lastReply = canFork ? [...split.own].reverse().concat([...(split.inherited ?? [])].reverse()).find((entry) => entry.turnEnd)?.uuid ?? null : null;

  return { entries: split.own, fork, replyActions, lastReply };
}
