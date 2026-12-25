import { useEffect, useState } from 'react';
import { openSocket } from '../../api/wsUrl';
import { applyStreamEvent, NOTHING, type Streaming } from './streamText';

const RETRY_MS = 3000;

/** Follows the text being written while a turn is going on. It is not stored: what was missed shows up in the transcript. */
export function useSessionStream(sessionId: number, active: boolean): Streaming {
  const [streaming, setStreaming] = useState<Streaming>(NOTHING);

  useEffect(() => {
    if (!active) return;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let cancelOpening: (() => void) | null = null;
    const retry = () => { timer = setTimeout(connect, RETRY_MS); };
    const attach = (opened: WebSocket) => {
      socket = opened;
      opened.onmessage = (message) => {
        try {
          const data = JSON.parse(message.data as string) as { type?: string; event?: unknown };
          if (data.type === 'partial') setStreaming((current) => applyStreamEvent(current, data.event));
        } catch { /* not ours */ }
      };
      // What was written while disconnected is not sent again: this message is left to the transcript.
      opened.onclose = () => { setStreaming(NOTHING); retry(); };
    };
    function connect() {
      cancelOpening = openSocket({ mode: 'session', sessionId: String(sessionId) }, {
        onSocket: attach,
        onFailure: (refused) => { if (!refused) retry(); },
      });
    }
    connect();
    return () => {
      cancelOpening?.();
      clearTimeout(timer);
      if (socket) { socket.onclose = null; socket.close(); }
      setStreaming(NOTHING);
    };
  }, [sessionId, active]);

  return streaming;
}
