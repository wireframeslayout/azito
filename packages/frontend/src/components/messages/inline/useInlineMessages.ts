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
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const waiting = messages.sent.some((m) => m.state === 'pending' || m.state === 'notified');
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;

  useEffect(() => {
    if (readOnly) return;
    const reader = createMessageReader(number, {
      noticeIds: () => idsRef.current,
      isActive: () => !pausedRef.current && document.visibilityState === 'visible',
      publish: (next) => setHeld({ number, messages: next }),
    });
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

  const wasPausedRef = useRef(false);
  useEffect(() => {
    if (paused) {
      wasPausedRef.current = true;
      readerRef.current?.hold();
      return;
    }
    // What changed while nothing was read is read at once.
    if (wasPausedRef.current) {
      wasPausedRef.current = false;
      readerRef.current?.read();
    }
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') readerRef.current?.hold();
      else if (waitingRef.current) readerRef.current?.read();
      else readerRef.current?.resume();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [paused]);

  useEffect(() => {
    if (!waiting || paused) return;
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') readerRef.current?.read();
    }, WAITING_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [waiting, paused]);

  const unreadable = useMemo((): InlineMessages => ({ byId: new Map(), sent: [], unavailable: new Set(ids) }), [ids]);
  return readOnly ? unreadable : messages;
}
