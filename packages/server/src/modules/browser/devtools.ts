// The relay behind `/ws?mode=devtools` (a signed-in connection to one page target of the hub's browser). This version has no
// screen that opens DevTools: its URL could not connect.
import type { WebSocket } from 'ws';
import WsClient from 'ws';
import { createBufferedMessageRelay, messageByteSize } from '../../shared/utils/BufferedMessageRelay';

// DevTools' initial burst of CDP commands (sent immediately on WS open, well
// before the upstream Chromium connection finishes connecting) can be large;
// size the buffer generously so none of it gets evicted before upstream is
// ready to receive it.
const DEVTOOLS_RELAY_MAX_BUFFERED = 1000;
const DEVTOOLS_RELAY_MAX_BYTES = 5 * 1024 * 1024;

export function handleDevtoolsRelay(ws: WebSocket, target: string): void {
  if (!/^[A-F0-9]{32}$/i.test(target)) {
    ws.send(JSON.stringify({ error: 'Invalid target ID' }));
    ws.close();
    return;
  }
  const cdpUrl = `ws://127.0.0.1:9222/devtools/page/${target}`;
  const cdpWs = new WsClient(cdpUrl);

  // The DevTools frontend fires a large burst of CDP commands immediately on
  // WS open, well before cdpWs (the upstream connection to Chromium) has
  // finished connecting. The old code only registered ws.on('message') inside
  // cdpWs.on('open'), so that entire early burst arrived with no listener
  // attached and was silently dropped — DevTools never got responses to its
  // init commands and showed "disconnected". Buffer from the start and flush
  // in arrival order once upstream is ready. No coalescing: CDP command
  // ids/responses must stay in order and none may be dropped, unlike e.g. the
  // browser WS handler's mouseMoved/resize coalescing.
  //
  // onOverflow: unlike an input-event stream, losing even one buffered CDP
  // command is unrecoverable — DevTools would wait forever on a response
  // that can now never arrive. So instead of the default drop-oldest
  // (silently keep going), an overflow here tears the whole connection down;
  // DevTools reconnects and retries its handshake from scratch.
  const messageRelay = createBufferedMessageRelay<Buffer | string>({
    maxBuffered: DEVTOOLS_RELAY_MAX_BUFFERED,
    maxBytes: DEVTOOLS_RELAY_MAX_BYTES,
    sizeOf: messageByteSize,
    onOverflow: () => {
      if (ws.readyState === ws.OPEN) ws.close(1011, 'relay buffer overflow');
      if (cdpWs.readyState === WsClient.OPEN) cdpWs.close();
    },
  });
  ws.on('message', (data: Buffer | string) => {
    messageRelay.push(data);
  });

  cdpWs.on('open', () => {
    messageRelay.deliverTo((data) => {
      if (cdpWs.readyState === WsClient.OPEN) {
        cdpWs.send(data.toString());
      }
    });
  });

  cdpWs.on('message', (data: Buffer | string) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(data.toString());
    }
  });

  cdpWs.on('close', () => {
    if (ws.readyState === ws.OPEN) ws.close();
  });

  cdpWs.on('error', () => {
    messageRelay.clear();
    if (ws.readyState === ws.OPEN) ws.close(1011, 'Upstream CDP connection failed');
  });

  ws.on('close', () => {
    messageRelay.clear();
    if (cdpWs.readyState === WsClient.OPEN) cdpWs.close();
  });
}
