import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { openSocket } from '../../api/wsUrl';
import { applyStreamEvent, NOTHING, type Streaming } from './streamText';

const RETRY_MS = 3000;
/** Pieces of text arrive faster than they can be drawn as markdown: they are shown this often. */
const SHOW_EVERY_MS = 100;

/** The text being written, outside React state: only what shows it renders when it grows. */
function createStreamStore() {
  let latest = NOTHING;
  let shown = NOTHING;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();
  const show = () => {
    timer = null;
    shown = latest;
    for (const listener of listeners) listener();
  };
  return {
    update(next: (current: Streaming) => Streaming) {
      const value = next(latest);
      if (value === latest) return;
      latest = value;
      timer ??= setTimeout(show, SHOW_EVERY_MS);
    },
    clear() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      latest = NOTHING;
      shown = NOTHING;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    get: () => shown,
  };
}

export type StreamStore = ReturnType<typeof createStreamStore>;

export function useStreaming(store: StreamStore): Streaming {
  return useSyncExternalStore(store.subscribe, store.get);
}

/**
 * Follows the text being written. It listens for as long as the conversation is shown, not only while a turn is known to run: the
 * screen learns of a turn a little late, and a message whose start is missed cannot be shown. What is missed otherwise (not stored)
 * shows up in the transcript. Read it with `useStreaming`, while a turn runs.
 */
export function useSessionStream(sessionId: number, running: boolean, onRequests?: () => void, enabled = true): StreamStore {
  const [store] = useState(createStreamStore);
  const [documentVisible, setDocumentVisible] = useState(() => document.visibilityState === 'visible');
  const onRequestsRef = useRef(onRequests);
  onRequestsRef.current = onRequests;

  useEffect(() => {
    const update = () => setDocumentVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  // A turn that is over leaves nothing behind for the next one.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) store.clear();
    wasRunning.current = running;
  }, [running, store]);

  const lastSessionId = useRef(sessionId);
  useEffect(() => {
    if (lastSessionId.current !== sessionId) store.clear();
    lastSessionId.current = sessionId;
  }, [sessionId, store]);

  useEffect(() => {
    if (!enabled || !documentVisible) return;
    let stopped = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelOpening: (() => void) | null = null;
    const retry = () => { if (!stopped) timer = setTimeout(connect, RETRY_MS); };
    const attach = (opened: WebSocket) => {
      socket = opened;
      opened.onmessage = (message) => {
        if (stopped) return;
        try {
          const data = JSON.parse(message.data as string) as { type?: string; event?: unknown };
          if (data.type === 'partial') store.update((current) => applyStreamEvent(current, data.event));
          // The requests changed: they are read with the rest of the conversation.
          else if (data.type === 'requests') onRequestsRef.current?.();
        } catch { /* not ours */ }
      };
      // What was written while disconnected is not sent again: this message is left to the transcript.
      opened.onclose = () => { store.clear(); retry(); };
    };
    function connect() {
      if (stopped) return;
      cancelOpening = openSocket({ mode: 'session', sessionId: String(sessionId) }, {
        onSocket: attach,
        onFailure: (refused) => { if (!refused) retry(); },
      });
    }
    connect();
    return () => {
      stopped = true;
      cancelOpening?.();
      if (timer !== undefined) clearTimeout(timer);
      store.clear();
      if (socket) { socket.onmessage = null; socket.onclose = null; socket.close(); }
    };
  }, [sessionId, store, enabled, documentVisible]);

  return store;
}
