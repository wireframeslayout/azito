import type { WebSocket } from 'ws';
import type { SessionRequests } from '../requests/SessionRequests';
import type { SessionEvents } from '../SessionEvents';

/**
 * `/ws?mode=session&sessionId=`: the text the agent is writing, as it comes, and its requests each time they change. What
 * is finished is read from the transcript.
 */
export function handleSessionStream(ws: WebSocket, events: SessionEvents, requests: Pick<SessionRequests, 'list'>, sessionId: number): void {
  if (!Number.isInteger(sessionId) || sessionId <= 0) {
    ws.close(1008, 'sessionId is required');
    return;
  }
  const send = (message: Record<string, unknown>): void => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  };
  let shown = '';
  const sendRequests = (): void => {
    const list = requests.list(sessionId);
    const text = JSON.stringify(list);
    if (text === shown) return;
    shown = text;
    send({ type: 'requests', sessionId, requests: list });
  };
  const stop = events.watch(sessionId, {
    // A sub agent's text is not the conversation's: it is read from its own transcript.
    partial: (data) => { if (data.parent_tool_use_id == null) send({ type: 'partial', sessionId, event: data.event }); },
    changed: sendRequests,
  });
  sendRequests();
  ws.on('close', stop);
  ws.on('error', stop);
}
