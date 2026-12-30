import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { openSocket } from '../api/wsUrl';
import { createReconnectCounter, type ReconnectCounter } from '../lib/reconnectCounter';

type BrowserConnectionState = 'connecting' | 'connected' | 'disconnected' | 'error';

export type BrowserSocketFailure =
  | { kind: 'refused' }
  | { kind: 'browser_closed' }
  | { kind: 'server_not_found' }
  | { kind: 'server_error'; message: string }
  /** There is no Chromium on the machine that runs the browser; `message` is what it said. */
  | { kind: 'runtime_missing'; message: string; windows: boolean; version: string };

interface UseBrowserSocketOptions {
  serverName: string;
  groupId: string;
  pageId: string;
  /** The view's root element: retries wait while it is off screen. */
  containerRef: RefObject<HTMLElement | null>;
  /** A message from the hub's browser socket, already parsed. */
  onMessage: (message: unknown) => void;
  /** A socket opened (also on every reconnect). */
  onOpen: () => void;
  /** A connection was lost or could not be opened. */
  onDisconnect: () => void;
}

interface BrowserSocket {
  connectionState: BrowserConnectionState;
  /** Why automatic reconnecting stopped; null while it may go on. */
  failure: BrowserSocketFailure | null;
  /** The picture on screen is from a lost connection and no frame has arrived since. */
  stale: boolean;
  /** Sends only while the socket is open; false when nothing was sent. */
  sendMessage: (message: unknown) => boolean;
  /** Tries again now with a fresh counter ("reconnect"). */
  reconnect: () => void;
}

const RECONNECT_BASE_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 15000;
const STABLE_CONNECTION_MS = 5000;
const REFUSED_CLOSE_CODE = 1008;
const BROWSER_CLOSED_CLOSE_CODE = 4001;
const WATCHED_ATTRIBUTES = ['style', 'class', 'hidden', 'inert', 'aria-hidden'];

function isElementShown(element: HTMLElement): boolean {
  return element.isConnected && (element.checkVisibility?.({ visibilityProperty: true }) ?? element.offsetParent !== null);
}

function newCounter(): ReconnectCounter {
  return createReconnectCounter({
    maxAttempts: null,
    baseDelayMs: RECONNECT_BASE_DELAY_MS,
    maxDelayMs: RECONNECT_MAX_DELAY_MS,
    stableMs: STABLE_CONNECTION_MS,
  });
}

export function useBrowserSocket({
  serverName,
  groupId,
  pageId,
  containerRef,
  onMessage,
  onOpen,
  onDisconnect,
}: UseBrowserSocketOptions): BrowserSocket {
  const [connectionState, setConnectionState] = useState<BrowserConnectionState>('connecting');
  const [failure, setFailure] = useState<BrowserSocketFailure | null>(null);
  const [stale, setStale] = useState(false);

  const callbacksRef = useRef({ onMessage, onOpen, onDisconnect });
  callbacksRef.current = { onMessage, onOpen, onDisconnect };
  const socketRef = useRef<WebSocket | null>(null);
  const openRef = useRef(false);
  const reconnectRef = useRef<() => void>(() => {});
  // Tab ids the hub has listed, per server + group: kept across tab switches so
  // reconnecting to another tab still asks the hub for its `resume` answer.
  const knownTabsRef = useRef<{ key: string; tabIds: Set<string> }>({ key: '', tabIds: new Set() });

  const sendMessage = useCallback((message: unknown): boolean => {
    const socket = socketRef.current;
    if (!openRef.current || socket === null || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }, []);

  const reconnect = useCallback((): void => {
    reconnectRef.current();
  }, []);

  useEffect(() => {
    setConnectionState('connecting');
    setFailure(null);
    setStale(false);

    let disposed = false;
    let counter = newCounter();
    let socket: WebSocket | null = null;
    let attemptActive = false;
    let attemptId = 0;
    let cancelOpening: (() => void) | null = null;
    let retryPending = false;
    let retryDelayMs = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let stalePicture = false;
    let waitingHidden = false;
    let endWatch: (() => void) | null = null;
    const knownKey = `${serverName}/${groupId}`;
    if (knownTabsRef.current.key !== knownKey) {
      knownTabsRef.current = { key: knownKey, tabIds: new Set() };
    }
    const knownTabs = knownTabsRef.current.tabIds;

    function isShown(): boolean {
      const element = containerRef.current;
      return element !== null && document.visibilityState === 'visible' && isElementShown(element);
    }

    function clearRetryTimer(): void {
      if (retryTimer === null) return;
      clearTimeout(retryTimer);
      retryTimer = null;
    }

    function clearWatch(): void {
      if (endWatch === null) return;
      const end = endWatch;
      endWatch = null;
      end();
    }

    // Only while a retry is waiting: reading offsetParent (or checkVisibility) forces layout.
    function startWatch(): void {
      if (endWatch !== null || disposed) return;
      const onShownChanged = (): void => {
        if (disposed || !retryPending) return;
        const shown = isShown();
        // Only a change of visibility matters: an unrelated attribute change
        // while waiting on screen must not skip the remaining delay.
        if (shown === !waitingHidden) return;
        waitingHidden = !shown;
        if (shown) resumeNow();
        else clearRetryTimer();
      };
      document.addEventListener('visibilitychange', onShownChanged);
      const observer = new MutationObserver(onShownChanged);
      const root: Element = containerRef.current ?? document.body;
      for (let node: Element | null = root; node !== null; node = node.parentElement) {
        observer.observe(node, { attributes: true, attributeFilter: WATCHED_ATTRIBUTES });
      }
      endWatch = () => {
        document.removeEventListener('visibilitychange', onShownChanged);
        observer.disconnect();
      };
    }

    function markStale(): void {
      if (stalePicture) return;
      stalePicture = true;
      setStale(true);
    }

    function clearStale(): void {
      if (!stalePicture) return;
      stalePicture = false;
      setStale(false);
    }

    function stopWith(nextFailure: BrowserSocketFailure): void {
      stopped = true;
      openRef.current = false;
      retryPending = false;
      clearRetryTimer();
      clearWatch();
      markStale();
      setFailure(nextFailure);
      setConnectionState('error');
    }

    function connectNow(): void {
      if (disposed || attemptActive) return;
      attemptActive = true;
      clearWatch();
      const id = ++attemptId;
      cancelOpening?.();
      cancelOpening = null;
      // A reconnect must not recreate a tab that was closed while disconnected:
      // the hub answers with the remaining tabs instead (or creates one when none are left).
      // Only ask for that once the hub has listed the tab: a tab just opened
      // with "+" is not known to the hub until its first tab list arrives.
      const params: Record<string, string> = {
        mode: 'browser',
        server: serverName,
        group: groupId,
        page: pageId,
      };
      if (knownTabs.has(pageId)) params.resume = '1';
      let answered = false;
      const cancel = openSocket(
        params,
        {
          onSocket: (opened) => {
            answered = true;
            if (disposed || id !== attemptId) {
              opened.close();
              return;
            }
            cancelOpening = null;
            attach(opened, id);
          },
          onFailure: (refused) => {
            answered = true;
            if (disposed || id !== attemptId) return;
            cancelOpening = null;
            attemptActive = false;
            callbacksRef.current.onDisconnect();
            if (refused) stopWith({ kind: 'refused' });
            else scheduleRetry();
          },
        },
      );
      // openSocket answers asynchronously; keep the cancel handle only while it has not answered.
      if (!answered) cancelOpening = cancel;
    }

    function attach(nextSocket: WebSocket, id: number): void {
      socket = nextSocket;
      socketRef.current = nextSocket;
      let closed = false;

      nextSocket.onopen = () => {
        if (disposed || id !== attemptId) return;
        openRef.current = true;
        counter.onOpen(Date.now());
        setFailure(null);
        setConnectionState('connected');
        callbacksRef.current.onOpen();
      };

      nextSocket.onmessage = (event: MessageEvent) => {
        if (disposed || id !== attemptId) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data as string);
        } catch {
          return;
        }
        if (parsed === null || typeof parsed !== 'object') return;
        const message = parsed as Record<string, unknown>;
        if (message.type === 'error') {
          const text = typeof message.message === 'string' ? message.message : '';
          stopWith(message.code === 'browser_runtime_missing' && typeof message.playwrightVersion === 'string'
            ? { kind: 'runtime_missing', message: text, windows: message.hostPlatform === 'win32', version: message.playwrightVersion }
            : { kind: 'server_error', message: text });
          return;
        }
        if (message.type === undefined && typeof message.error === 'string') {
          stopWith(message.error === 'Server not found'
            ? { kind: 'server_not_found' }
            : { kind: 'server_error', message: message.error });
          return;
        }
        if (message.type === 'frame') clearStale();
        if (message.type === 'tabs' && Array.isArray(message.tabs)) {
          for (const tab of message.tabs) {
            if (tab !== null && typeof tab === 'object') {
              const tabId = (tab as Record<string, unknown>).tabId;
              if (typeof tabId === 'string') knownTabs.add(tabId);
            }
          }
        }
        callbacksRef.current.onMessage(parsed);
      };

      nextSocket.onerror = () => {
        if (disposed || id !== attemptId) return;
        setConnectionState('error');
      };

      nextSocket.onclose = (event?: CloseEvent) => {
        if (disposed || id !== attemptId || closed) return;
        closed = true;
        openRef.current = false;
        attemptActive = false;
        callbacksRef.current.onDisconnect();
        if (stopped) return;
        if (event?.code === BROWSER_CLOSED_CLOSE_CODE) {
          stopWith({ kind: 'browser_closed' });
          return;
        }
        if (event?.code === REFUSED_CLOSE_CODE) {
          stopWith({ kind: 'refused' });
          return;
        }
        scheduleRetry();
      };
    }

    function scheduleRetry(): void {
      if (disposed || stopped || retryPending || attemptActive) return;
      const decision = counter.onClose(Date.now());
      // maxAttempts is null, so the counter never gives up.
      if (decision.action !== 'reconnect') return;
      retryPending = true;
      retryDelayMs = decision.delayMs;
      setConnectionState('disconnected');
      markStale();
      const shown = isShown();
      waitingHidden = !shown;
      startWatch();
      if (shown) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          resumeNow();
        }, retryDelayMs);
      }
    }

    function resumeNow(): void {
      if (disposed || !retryPending || attemptActive) return;
      retryPending = false;
      clearRetryTimer();
      clearWatch();
      connectNow();
    }

    function reconnectNow(): void {
      if (disposed) return;
      clearRetryTimer();
      clearWatch();
      retryPending = false;
      stopped = false;
      counter = newCounter();
      setFailure(null);
      setConnectionState('disconnected');
      cancelOpening?.();
      cancelOpening = null;
      if (socket !== null) {
        const previous = socket;
        socket = null;
        if (socketRef.current === previous) socketRef.current = null;
        openRef.current = false;
        previous.onopen = null;
        previous.onmessage = null;
        previous.onerror = null;
        previous.onclose = null;
        try { previous.close(); } catch { /* already closed */ }
      }
      attemptActive = false;
      connectNow();
    }

    reconnectRef.current = reconnectNow;
    connectNow();

    return () => {
      disposed = true;
      if (reconnectRef.current === reconnectNow) reconnectRef.current = () => {};
      clearRetryTimer();
      clearWatch();
      cancelOpening?.();
      cancelOpening = null;
      const previous = socket;
      socket = null;
      if (socketRef.current === previous) socketRef.current = null;
      openRef.current = false;
      if (previous !== null) {
        previous.onopen = null;
        previous.onmessage = null;
        previous.onerror = null;
        previous.onclose = null;
        try { previous.close(); } catch { /* already closed */ }
      }
    };
  }, [serverName, groupId, pageId, containerRef]);

  return { connectionState, failure, stale, sendMessage, reconnect };
}
