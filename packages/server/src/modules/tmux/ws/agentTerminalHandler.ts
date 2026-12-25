import type { WebSocket } from 'ws';
import type { IMuxTransport, ITerminalStream, OpenTerminalOpts } from '../../servers/transport/ServerTransport';
import type { MuxRef, PaneOrdinal } from '@azito/shared';

const PING_INTERVAL_MS = 15_000;

export function handleAgentTerminal(
  ws: WebSocket,
  ref: MuxRef,
  ordinal: PaneOrdinal,
  cols: number,
  rows: number,
  transport: IMuxTransport,
  terminalOpts?: OpenTerminalOpts,
): void {
  let closed = false;
  let activeStream: ITerminalStream | null = null;
  let missedPongs = 0;

  ws.on('pong', () => { missedPongs = 0; });
  const pingTimer = setInterval(() => {
    if (missedPongs >= 2) { ws.terminate(); return; }
    missedPongs++;
    ws.ping();
  }, PING_INTERVAL_MS);
  pingTimer.unref();

  const cleanup = () => {
    closed = true;
    clearInterval(pingTimer);
    activeStream?.close();
    activeStream = null;
  };

  ws.on('close', cleanup);

  transport
    .openTerminal(ref, ordinal, cols, rows, terminalOpts)
    .then((stream) => {
      if (closed) { stream.close(); return; }
      activeStream = stream;

      stream.on('data', (data: string) => {
        if (ws.readyState === ws.OPEN) ws.send(data);
      });

      stream.on('close', () => {
        if (ws.readyState === ws.OPEN) ws.close();
      });

      ws.on('message', (msg: Buffer | string, isBinary?: boolean) => {
        // The hub sends terminal bytes (never a control message) as a binary frame.
        if (isBinary) return stream.write(msg);
        const str = msg.toString();
        try {
          const parsed = JSON.parse(str);
          if (parsed.type === 'resize') {
            stream.resize(parsed.cols, parsed.rows);
            return;
          }
        } catch {
          // not JSON — pass through as raw input
        }
        stream.write(str);
      });
    })
    .catch((err: Error) => {
      if (err.message === 'WINDOW_NOT_FOUND') {
        ws.close(4404, 'window not found');
      } else {
        ws.send(`\r\n${err.message}\r\n`);
        ws.close();
      }
    });
}
