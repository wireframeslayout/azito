import { useEffect, useMemo, useRef, useState } from 'react';
import { useIsReadOnly } from '../../../hooks/useAuthSelf';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';
import { createMessageReader, NO_MESSAGES } from './messageReader';
import { noticeIds, type InlineMessages } from './placeMessages';

const WAITING_INTERVAL_MS = 30_000;

/**
 * The messages conversation W-`number` sent and received, for its log. `entries` are the records on screen. A `read` device
 * asks for nothing. `paused`: the conversation is covered.
 */
export function useInlineMessages(number: number, entries: readonly TranscriptEntry[], { paused }: { paused: boolean }): InlineMessages {
  const readOnly = useIsReadOnly();
  const [held, setHeld] = useState({ number, messages: NO_MESSAGES });
  const messages = held.number === number ? held.messages : NO_MESSAGES;
  const ids = useMemo(() => noticeIds(entries), [entries]);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const readerRef = useRef<ReturnType<typeof createMessageReader> | null>(null);

  useEffect(() => {
    if (readOnly) return;
    const reader = createMessageReader(number, () => idsRef.current, (next) => setHeld({ number, messages: next }));
    readerRef.current = reader;
    reader.read();
    return () => {
      reader.stop();
      readerRef.current = null;
    };
  }, [number, readOnly]);

  const lastUuid = entries.at(-1)?.uuid;
  useEffect(() => {
    if (lastUuid !== undefined) readerRef.current?.recordEndsAt(lastUuid);
  }, [lastUuid, number, readOnly]);

  const wanted = ids.join(',');
  useEffect(() => { readerRef.current?.readNotices(); }, [wanted]);

  const waiting = [...messages.byId.values()].some((m) => m.direction === 'out' && (m.state === 'pending' || m.state === 'notified'));
  const wasPausedRef = useRef(false);
  useEffect(() => {
    if (paused) { wasPausedRef.current = true; return; }
    const readIfVisible = () => { if (document.visibilityState === 'visible') readerRef.current?.read(); };
    // What changed while nothing was read is read at once.
    if (wasPausedRef.current) {
      wasPausedRef.current = false;
      readIfVisible();
    }
    if (!waiting) return;
    const interval = setInterval(readIfVisible, WAITING_INTERVAL_MS);
    document.addEventListener('visibilitychange', readIfVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', readIfVisible);
    };
  }, [waiting, paused]);

  const unreadable = useMemo((): InlineMessages => ({ byId: new Map(), unavailable: new Set(ids) }), [ids]);
  return readOnly ? unreadable : messages;
}
