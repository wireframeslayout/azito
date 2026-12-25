import { useEffect, useState } from 'react';
import { buildWsUrl } from '../../api/wsUrl';
import { applyStreamEvent, NOTHING, type Streaming } from './streamText';

const RETRY_MS = 3000;

/** Follows the text being written while a turn is going on. It is not stored: what was missed shows up in the transcript. */
export function useSessionStream(sessionId: number, active: boolean): Streaming {
  const [streaming, setStreaming] = useState<Streaming>(NOTHING);

  useEffect(() => {
    if (!active) return;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      socket = new WebSocket(buildWsUrl({ mode: 'session', sessionId: String(sessionId) }));
      socket.onmessage = (message) => {
        try {
          const data = JSON.parse(message.data as string) as { type?: string; event?: unknown };
          if (data.type === 'partial') setStreaming((current) => applyStreamEvent(current, data.event));
        } catch { /* not ours */ }
      };
      socket.onclose = () => { timer = setTimeout(connect, RETRY_MS); };
    };
    connect();
    return () => {
      clearTimeout(timer);
      if (socket) { socket.onclose = null; socket.close(); }
      setStreaming(NOTHING);
    };
  }, [sessionId, active]);

  return streaming;
}
