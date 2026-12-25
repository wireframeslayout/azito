import * as net from 'net';
import { pipeline } from 'stream';
import { createWebSocketStream, type WebSocket } from 'ws';
import { RUNNER_RELAY_NO_RUNNER, runnerRelayQuery } from '../shared/sessionRunner/agentWire';
import type { AgentRunners } from './agentRunners';

/** As many connections as conversations a hub may follow at once, with room for the looks beside them. */
export const MAX_RUNNER_RELAYS = 64;

/**
 * Relays a WebSocket to the runner of one start, byte for byte: the hub proves it holds the runner's key and speaks the
 * runner's protocol through it. Where to connect is worked out here from the conversation, never taken from the hub.
 */
export function createRunnerRelay(runners: AgentRunners): (ws: WebSocket, params: URLSearchParams) => void {
  let active = 0;
  return (ws, params) => {
    const query = runnerRelayQuery.safeParse(Object.fromEntries(params));
    if (!query.success) return ws.close(1008, 'invalid runner');
    if (active >= MAX_RUNNER_RELAYS) return ws.close(1013, 'too many runner relays');
    let endpoint: string | null;
    try {
      endpoint = runners.endpointOf(query.data);
    } catch {
      endpoint = null;
    }
    if (endpoint === null) return ws.close(RUNNER_RELAY_NO_RUNNER, 'no runner');
    active += 1;
    const upstream = net.connect(endpoint);
    const wsStream = createWebSocketStream(ws);
    // What arrives before the pipe is up is held by the stream, not dropped.
    upstream.once('connect', () => {
      pipeline(wsStream, upstream, () => undefined);
      pipeline(upstream, wsStream, () => undefined);
    });
    upstream.once('error', () => {
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(RUNNER_RELAY_NO_RUNNER, 'no runner');
    });
    upstream.once('close', () => wsStream.destroy());
    ws.once('close', () => {
      active -= 1;
      upstream.destroy();
    });
    wsStream.on('error', () => upstream.destroy());
  };
}
