import type { WebSocket } from 'ws';
import type { SessionEvents } from '../SessionEvents';

/** `/ws?mode=session&sessionId=`: the text the agent is writing, as it comes. What is finished is read from the transcript. */
export function handleSessionStream(ws: WebSocket, events: SessionEvents, sessionId: number): void {
  if (!Number.isInteger(sessionId) || sessionId <= 0) {
    ws.close(1008, 'sessionId is required');
    return;
  }
  const stop = events.watch(sessionId, (data) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'partial', sessionId, event: data.event }));
  });
  ws.on('close', stop);
  ws.on('error', stop);
}
