import { useEffect, useRef, useState } from 'react';
import { openSocket } from '../../api/wsUrl';
import { applyStreamEvent, NOTHING, type Streaming } from './streamText';

const RETRY_MS = 3000;

/**
 * Follows the text being written. It listens for as long as the conversation is shown, not only while a turn is known to run: the
 * screen learns of a turn a little late, and a message whose start is missed cannot be shown. What is missed otherwise (not stored)
 * shows up in the transcript. `running` says whether to show it.
 */
export function useSessionStream(sessionId: number, running: boolean): Streaming {
  const [streaming, setStreaming] = useState<Streaming>(NOTHING);

  // A turn that is over leaves nothing behind for the next one.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) setStreaming(NOTHING);
    wasRunning.current = running;
  }, [running]);

  useEffect(() => {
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
  }, [sessionId]);

  return running ? streaming : NOTHING;
}
