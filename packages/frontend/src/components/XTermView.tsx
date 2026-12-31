import { shouldHandleTerminalKey } from '../lib/hotkeys/terminalDispatch';
import { useHotkeyDispatch } from '../hooks/useHotkeys';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useTmuxTouchScroll } from '../hooks/useTmuxTouchScroll';
import { useIsMobile } from '../hooks/useIsMobile';
import { useSupervisedLoadingOverlay } from '../hooks/useSupervisedLoadingOverlay';
import { refusedKey } from '../api/readScope';
import { useToast } from '../hooks/useToast';
import { Spinner } from './ui/Spinner';
import { Chip } from './ui/Chip';
import { useTerminalTheme } from '../hooks/useTerminalTheme';
import { createOsc52Extractor } from '../utils/osc52';
import { openSocket } from '../api/wsUrl';
import { terminalWsParams, legacyTargetWsParams, terminalRefFromTabTarget, terminalConnectionKey, type TerminalRef } from '../lib/terminalRef';
import TerminalBackdrop from './TerminalBackdrop';
import { TERMINAL_CLOSE } from '@azito/shared';
import type { PaneUnavailableReason } from '../lib/paneState';
import { createReconnectCounter } from '../lib/reconnectCounter';

// SP端末クイックキーフッター（TerminalQuickKeyBar）と⌨透過パッド（MobileKeyboardOverlay）が
// 送出しうるキー全種を網羅する。両者ともこのマップ経由でアクティブなWS接続へ直接キーを流す
// （Issue #69 T3 — 新規のsend実装を作らず、この既存経路をXTermViewRefで外部公開して再利用する）。
const SPECIAL_KEY_MAP: Record<string, string> = {
  'Enter': '\r', 'Escape': '\x1b', 'Tab': '\t',
  'Up': '\x1b[A', 'Down': '\x1b[B', 'Left': '\x1b[D', 'Right': '\x1b[C',
  'C-c': '\x03', 'C-d': '\x04',
  'y': 'y', 'n': 'n',
};

function agentLaunchLabel(token: string | null, t: (key: string) => string): string {
  if (token === 'claude') return t('terminal.launchingClaude');
  if (token === 'codex') return t('terminal.launchingCodex');
  return t('terminal.launchingAgent');
}

const RECONNECT_MAX_ATTEMPTS = 8;
const RECONNECT_BASE_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 15000;
// open からこの時間以上持続した接続だけを「安定」とみなし、再接続カウンタをリセットする。
const STABLE_CONNECTION_MS = 5000;
// オフラインのペイン（tmux target は存在するが出力が一切流れてこない）に接続すると、WS の
// open は成立してもデータが永久に来ず、useSupervisedLoadingOverlay の「接続中…」スピナーが
// 無期限に回り続ける。初回接続に限りこのタイムアウトで打ち切り、明示的なエラー状態へ遷移させる。
const CONNECT_DATA_TIMEOUT_MS = 10000;
const INPUT_HINT_MS = 4000;

async function writeClipboard(
  text: string,
  onError: (msg: string) => void,
  t: TFunction<'common'>,
): Promise<void> {
  if (!navigator.clipboard) {
    onError(t('terminal.clipboardFailed'));
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    onError(t('terminal.copyError', { error: err instanceof Error ? err.message : String(err) }));
  }
}

export interface XTermViewHandle {
  /**
   * TerminalQuickKeyBar / MobileKeyboardOverlay がこの端末表示に直接キーを送出するための
   * ハンドル（Issue #69 T3）。SPECIAL_KEY_MAP に載っているキー名のみ有効。既存の内部
   * sendSpecialKey をそのまま公開するだけで、送出経路（アクティブなWS接続）は増やさない。
   */
  sendKey: (key: string) => void;
}

interface XTermViewProps {
  serverName: string;
  target: string;
  /** Whether this pane can be supervised and needs its readiness lookup. */
  supervised?: boolean;
  terminalRef?: TerminalRef;
  /**
   * Asked at each connection whether the terminal may take the keyboard. Absent: it always does, as soon as the socket
   * opens. Given: it does once the pane has answered, and nothing typed before that is sent; where something was, the
   * terminal does not take the keyboard (and lets go of it), so that no part of a line arrives without its start. A
   * terminal that had the keyboard when it was taken down to connect again takes it back where nothing else has it.
   */
  takesFocus?: (element: HTMLElement) => boolean;
  onDisconnect?: () => void;
  onWindowNotFound?: () => void;
  /** The hub closed the socket because the pane cannot be attached (stopped pane, empty window); no reconnect is tried. */
  onPaneUnavailable?: (reason: PaneUnavailableReason) => void;
  onMaxRetriesReached?: () => void;
  onConnectTimeout?: () => void;
}

const XTermView = forwardRef<XTermViewHandle, XTermViewProps>(function XTermView({ serverName, target, terminalRef, supervised = true, takesFocus, onDisconnect, onWindowNotFound, onPaneUnavailable, onMaxRetriesReached, onConnectTimeout }, ref) {
  // The connect effect must re-run when the ref the connection is built from changes (e.g. a tmux-kind ref used before
  // sessions arrived becomes a windowId), even when `target` stays the same. A stable string key avoids object identity churn.
  const connectionKey = terminalConnectionKey(serverName, target, terminalRef);
  const { t } = useTranslation('common');
  const { dispatchFromTerminal } = useHotkeyDispatch();
  const dispatchRef = useRef(dispatchFromTerminal);
  dispatchRef.current = dispatchFromTerminal;
  const containerRef = useRef<HTMLDivElement>(null);
  const takesFocusRef = useRef(takesFocus);
  takesFocusRef.current = takesFocus;
  const hadFocusRef = useRef(false);
  /** The keyboard was held back from the person at the terminal: what to do about it is said for a moment. */
  const [isHeldBack, setHeldBack] = useState(false);
  useEffect(() => {
    if (!isHeldBack) return;
    const timer = setTimeout(() => setHeldBack(false), INPUT_HINT_MS);
    return () => clearTimeout(timer);
  }, [isHeldBack]);
  /** Asked before something is put in by hand: false while the connection still holds input, which is then left out. */
  const putInRef = useRef<() => boolean>(() => true);
  const termRef = useRef<any>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const fitRef = useRef<any>(null);
  const roRef = useRef<ResizeObserver | null>(null);
  const ioRef = useRef<IntersectionObserver | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const connectDataTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const loadingOverlay = useSupervisedLoadingOverlay(serverName, target, undefined, supervised);
  const isMobile = useIsMobile();
  const { xtermTheme } = useTerminalTheme();
  const { showToast } = useToast();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const showClipboardError = useCallback((msg: string) => showToastRef.current(msg, { error: true }), []);
  const tRef = useRef(t);
  tRef.current = t;
  const xtermThemeRef = useRef(xtermTheme);
  xtermThemeRef.current = xtermTheme;

  const sendSpecialKey = useCallback((key: string) => {
    if (putInRef.current() && wsRef.current?.readyState === WebSocket.OPEN) {
      const seq = SPECIAL_KEY_MAP[key];
      if (seq) wsRef.current.send(seq);
    }
  }, []);

  useImperativeHandle(ref, () => ({ sendKey: sendSpecialKey }), [sendSpecialKey]);

  const fontSize = isMobile ? 12 : 14;

  useTmuxTouchScroll({ containerRef });

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    fitRef.current?.fit();
  }, [fontSize]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = xtermTheme;
  }, [xtermTheme]);

  useEffect(() => {
    if (!containerRef.current) return;
    let disposed = false;
    let cancelOpening: (() => void) | null = null;
    let terminalContainer: HTMLDivElement | null = null;
    let focusHandler: (() => void) | null = null;
    let pasteHandler: ((event: ClipboardEvent) => void) | null = null;
    let documentPasteHandler: ((event: ClipboardEvent) => void) | null = null;
    let sizeCheckInterval: ReturnType<typeof setInterval> | undefined;
    let sizeCheckTimeout: ReturnType<typeof setTimeout> | undefined;
    let onDataDisposable: { dispose: () => void } | null = null;
    // With `takesFocus`, what is typed goes to the pane only once it has answered: the hub drops what comes before that.
    const holdsInput = !!takesFocusRef.current;
    let answered = false;
    let typedEarly = false;
    const noteTyped = (event: KeyboardEvent) => {
      if (!answered && (event.key.length === 1 || event.key === 'Enter' || event.key === 'Backspace' || event.key === 'Process')) typedEarly = true;
    };
    // An on-screen keyboard names no key in `keydown`: what it puts in is told by `beforeinput`.
    const noteInput = () => { if (!answered) typedEarly = true; };
    if (holdsInput) {
      document.addEventListener('keydown', noteTyped, true);
      document.addEventListener('beforeinput', noteInput, true);
    }
    const takesInput = () => !holdsInput || answered;
    putInRef.current = () => {
      if (takesInput()) return true;
      typedEarly = true;
      return false;
    };
    async function init() {
      const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
        import('@xterm/addon-web-links'),
        // Bundled, not from a CDN: the terminal must lay out on a host that cannot reach the internet.
        import('@xterm/xterm/css/xterm.css'),
      ]);
      if (disposed || !containerRef.current) return;

      const terminal = new Terminal({ cursorBlink: true, fontSize, fontFamily: "'JetBrainsMono Nerd Font', 'JetBrains Mono', monospace", theme: xtermThemeRef.current, allowTransparency: true, allowProposedApi: true, scrollback: 5000 });
      termRef.current = terminal;
      const fitAddon = new FitAddon();
      fitRef.current = fitAddon;
      terminal.loadAddon(fitAddon);
      terminal.loadAddon(new WebLinksAddon());
      terminal.open(containerRef.current);

      terminalContainer = containerRef.current;
      focusHandler = () => terminal.focus();
      const handlePaste = (event: ClipboardEvent) => {
        const text = event.clipboardData?.getData('text/plain');
        if (!text) return;

        event.preventDefault();
        event.stopPropagation();
        terminal.focus();
        if (putInRef.current() && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(text);
        }
      };
      pasteHandler = handlePaste;
      documentPasteHandler = (event: ClipboardEvent) => {
        const targetNode = event.target instanceof Node ? event.target : null;
        const activeNode = document.activeElement;
        if (!terminalContainer) return;
        if (
          (targetNode && terminalContainer.contains(targetNode)) ||
          (activeNode && terminalContainer.contains(activeNode))
        ) {
          handlePaste(event);
        }
      };
      terminal.attachCustomKeyEventHandler((event: KeyboardEvent) => {
        if (shouldHandleTerminalKey(event, dispatchRef.current)) return false;
        if (event.type !== 'keydown') return true;
        const key = event.key.toLowerCase();
        const mod = event.ctrlKey || event.metaKey;
        if (!mod) return true;

        if (key === 'c' && terminal.hasSelection()) {
          const selection = terminal.getSelection();
          if (selection) {
            writeClipboard(selection, showClipboardError, tRef.current);
            terminal.clearSelection();
          }
          return false;
        }

        if (key === 'v') {
          return false;
        }

        return true;
      });


      terminalContainer.addEventListener('mousedown', focusHandler);
      terminalContainer.addEventListener('paste', pasteHandler, true);
      document.addEventListener('paste', documentPasteHandler, true);

      let resizeTimer: ReturnType<typeof setTimeout> | undefined;
      const doFit = () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          fitAddon.fit();
          if (terminal.cols > 2 && terminal.rows > 2 && wsRef.current?.readyState === WebSocket.OPEN)
            wsRef.current.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }));
        }, 100);
      };
      const ro = new ResizeObserver((entries) => {
        const e = entries[0];
        if (!e || e.contentRect.width < 10 || e.contentRect.height < 10) return;
        doFit();
      });
      roRef.current = ro;
      if (containerRef.current) ro.observe(containerRef.current);
      resizeHandler = doFit;
      window.addEventListener('resize', doFit);

      // タブが非表示→表示に切り替わったとき（ワークスペースのタブ切替など）は、隠れていた間の変化に合わせて refit する
      let wasVisible = true;
      const io = new IntersectionObserver((entries) => {
        const e = entries[0];
        if (!e) return;
        if (e.isIntersecting) {
          if (!wasVisible) {
            requestAnimationFrame(() => fitAddon.fit());
          }
          wasVisible = true;
        } else {
          wasVisible = false;
        }
      });
      ioRef.current = io;
      if (containerRef.current) io.observe(containerRef.current);

      function waitForSize(cb: () => void) {
        fitAddon.fit();
        if (terminal.cols > 2 && terminal.rows > 2) { cb(); return; }
        sizeCheckInterval = setInterval(() => {
          if (disposed) { clearInterval(sizeCheckInterval); return; }
          fitAddon.fit();
          if (terminal.cols > 2 && terminal.rows > 2) { clearInterval(sizeCheckInterval); cb(); }
        }, 100);
        sizeCheckTimeout = setTimeout(() => clearInterval(sizeCheckInterval), 5000);
      }

      waitForSize(() => {
        if (disposed) return;
        const counter = createReconnectCounter({
          maxAttempts: RECONNECT_MAX_ATTEMPTS,
          baseDelayMs: RECONNECT_BASE_DELAY_MS,
          maxDelayMs: RECONNECT_MAX_DELAY_MS,
          stableMs: STABLE_CONNECTION_MS,
        });
        let firstDisconnect = true;

        function connect() {
          if (disposed) return;
          onDataDisposable?.dispose();
          onDataDisposable = null;
          const prev = wsRef.current;
          if (prev) {
            prev.onclose = null;
            prev.onerror = null;
            prev.onmessage = null;
            try { prev.close(); } catch { /* already closed */ }
          }
          clearTimeout(connectDataTimerRef.current);
          cancelOpening?.();

          // A `w<id>` placeholder target can never be served by the legacy target= path;
          // recover the windowId form when the caller did not pass terminalRef.
          const effectiveRef = terminalRef ?? (target.includes(':') ? undefined : terminalRefFromTabTarget(serverName, target) ?? undefined);
          const wsParams = effectiveRef
            ? terminalWsParams(effectiveRef, terminal.cols, terminal.rows)
            : legacyTargetWsParams(serverName, target, terminal.cols, terminal.rows);
          cancelOpening = openSocket(wsParams, {
            onSocket: attach,
            // No ticket: the hub is unreachable (retried like a dropped connection) or this device may not open terminals.
            onFailure: (refused) => {
              if (disposed) return;
              if (!refused) { retryOrGiveUp(); return; }
              // Nothing is going to come: the cover over the terminal does not wait for the agent in it.
              loadingOverlay.dismiss();
              terminal.write(`\r\n\x1b[33m[${tRef.current(refusedKey())}]\x1b[0m\r\n`);
            },
          });
        }

        function retryOrGiveUp() {
          if (firstDisconnect) {
            firstDisconnect = false;
            onDisconnect?.();
          }
          const decision = counter.onClose(Date.now());
          if (decision.action === 'reconnect') {
            terminal.write(`\r\n\x1b[33m[${tRef.current('terminal.reconnecting', { attempt: decision.attempt, max: RECONNECT_MAX_ATTEMPTS })}]\x1b[0m\r\n`);
            reconnectTimerRef.current = setTimeout(connect, decision.delayMs);
          } else {
            terminal.write(`\r\n\x1b[33m[${tRef.current('terminal.connectionClosed')}]\x1b[0m\r\n`);
            onMaxRetriesReached?.();
          }
        }

        function handOverKeyboard() {
          answered = true;
          const hadFocus = hadFocusRef.current && document.activeElement === document.body;
          hadFocusRef.current = false;
          if (typedEarly) {
            typedEarly = false;
            const hasKeyboard = terminalContainer!.contains(document.activeElement);
            setHeldBack(hasKeyboard || hadFocus || takesFocusRef.current!(terminalContainer!));
            if (hasKeyboard) terminal.blur();
          } else if (hadFocus || takesFocusRef.current!(terminalContainer!)) {
            terminal.focus();
          }
        }

        function attach(ws: WebSocket) {
          const extractOsc52 = createOsc52Extractor((text) => {
            writeClipboard(text, showClipboardError, tRef.current);
          });
          wsRef.current = ws;
          let firstMsg = true;
          let connectTimedOut = false;
          connectDataTimerRef.current = setTimeout(() => {
            if (disposed || !firstMsg) return;
            connectTimedOut = true;
            if (counter.isFirstAttempt()) {
              onConnectTimeout?.();
            }
            try { ws.close(); } catch { /* already closed */ }
          }, CONNECT_DATA_TIMEOUT_MS);
          ws.onopen = () => {
            counter.onOpen(Date.now());
            firstDisconnect = true;
            if (!holdsInput) terminal.focus();
            fitAddon.fit();
            ws.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }));
          };
          ws.onmessage = (e: MessageEvent) => {
            if (firstMsg) {
              firstMsg = false;
              clearTimeout(connectDataTimerRef.current);
              loadingOverlay.markConnected();
              if (holdsInput) handOverKeyboard();
            }
            const data = typeof e.data === 'string' ? e.data : '';
            extractOsc52(data);
            terminal.write(e.data);
          };
          ws.onclose = (e) => {
            answered = false;
            setHeldBack(false);
            clearTimeout(connectDataTimerRef.current);
            if (disposed) return;
            if (connectTimedOut && counter.isFirstAttempt()) return;
            if (e.code === TERMINAL_CLOSE.windowNotFound.code) { onWindowNotFound?.(); return; }
            if (e.code === TERMINAL_CLOSE.paneStopped.code) { onPaneUnavailable?.('pane_stopped'); return; }
            if (e.code === TERMINAL_CLOSE.windowEmpty.code) { onPaneUnavailable?.('window_empty'); return; }
            if (e.code === TERMINAL_CLOSE.paneClosed.code) { onPaneUnavailable?.('pane_closed'); return; }
            retryOrGiveUp();
          };
          ws.onerror = () => { /* close event follows */ };
          onDataDisposable = terminal.onData((d: string) => { if (takesInput() && ws.readyState === WebSocket.OPEN) ws.send(d); });
        }

        connect();
      });
    }

    let resizeHandler: (() => void) | null = null;
    init().catch((err) => {
      console.error('terminal init failed', err);
      onConnectTimeout?.();
    });
    return () => {
      disposed = true;
      // Before the element goes: the keyboard it had goes with it.
      hadFocusRef.current = !!terminalContainer?.contains(document.activeElement);
      cancelOpening?.();
      if (terminalContainer && focusHandler) {
        terminalContainer.removeEventListener('mousedown', focusHandler);
      }
      if (terminalContainer && pasteHandler) {
        terminalContainer.removeEventListener('paste', pasteHandler, true);
      }
      if (documentPasteHandler) {
        document.removeEventListener('paste', documentPasteHandler, true);
      }
      document.removeEventListener('keydown', noteTyped, true);
      document.removeEventListener('beforeinput', noteInput, true);
      if (resizeHandler) {
        window.removeEventListener('resize', resizeHandler);
      }
      clearInterval(sizeCheckInterval);
      clearTimeout(sizeCheckTimeout);
      clearTimeout(reconnectTimerRef.current);
      clearTimeout(connectDataTimerRef.current);
      onDataDisposable?.dispose();
      roRef.current?.disconnect();
      ioRef.current?.disconnect();
      wsRef.current?.close();
      // Not at once: xterm sets a timer in `open` that reads its renderer, and does not cancel it when disposed (5.5:
      // "Cannot read properties of undefined (reading 'dimensions')" when a terminal is replaced as soon as it opens). Ours
      // is set after it, so it has run by then. The element is taken out now: a terminal opened here next must not find it.
      const terminal = termRef.current;
      terminal?.element?.remove();
      if (terminal) setTimeout(() => terminal.dispose());
    };
  }, [connectionKey]);
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        background: 'transparent',
      }}
    >
      <TerminalBackdrop variant="terminal" />
      {/* The space around the rows is outside of what is measured: the fit addon counts the padding of the terminal's own parent as room for rows. */}
      <div style={{ flex: 1, minHeight: 0, padding: 4, position: 'relative', zIndex: 1 }}>
        <div ref={containerRef} tabIndex={0} onFocus={() => setHeldBack(false)} style={{ height: '100%', overflow: 'hidden', outline: 'none' }} />
      </div>
      {takesFocus && (
        // Over the terminal, and no obstacle to the press it asks for.
        <div role="status" style={{ position: 'absolute', left: 0, right: 0, bottom: 'var(--space-3)', display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 4 }}>
          {isHeldBack && <Chip className="raised-surface" style={{ color: 'var(--text)', background: 'var(--bg-elevated)' }}>{t('terminal.pressToType')}</Chip>}
        </div>
      )}
      {loadingOverlay.mounted && (
        <div
          role="status"
          className="terminal-loading-overlay raised-surface"
          onTransitionEnd={loadingOverlay.handleTransitionEnd}
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 16,
            // 半透明化される --bg ではなく常時不透明の土台色（Workspaceスコープでは --bg が透過し背後のペインが見える）
            background: 'var(--bg-solid)',
            zIndex: 5,
            opacity: loadingOverlay.fadingOut ? 0 : 1,
          }}
        >
          <Spinner
            size={30}
            color={loadingOverlay.phase === 'timeout' ? 'var(--warning)' : 'var(--accent)'}
            trackColor={loadingOverlay.phase === 'timeout' ? 'var(--warning-a15)' : 'var(--accent-a15)'}
            paused={loadingOverlay.phase === 'timeout'}
          />
          <span style={{ color: 'var(--text)', fontSize: 'var(--font-md)' }}>
            {loadingOverlay.phase === 'connecting' && t('terminal.connecting')}
            {loadingOverlay.phase === 'launching' && agentLaunchLabel(loadingOverlay.agentToken, t)}
            {loadingOverlay.phase === 'timeout' && t('terminal.launchTimeout')}
          </span>
          {loadingOverlay.phase === 'launching' && loadingOverlay.agentToken && (
            <span
              className="raised-surface"
              style={{
                color: 'var(--purple)',
                background: 'var(--purple-a15)',
                border: '1px solid var(--purple-a35)',
                borderRadius: 'var(--radius-full)',
                padding: '2px 10px',
                fontSize: 'var(--font-xs)',
                fontFamily: 'monospace',
              }}
            >
              ✳ {loadingOverlay.agentToken}
            </span>
          )}
          {loadingOverlay.phase === 'launching' && (
            <span style={{ color: 'var(--text-dim)', fontSize: 'var(--font-xs)', fontFamily: 'monospace' }}>{t('terminal.supervisedMonitoring')}</span>
          )}
          {loadingOverlay.phase === 'timeout' && (
            <span style={{ color: 'var(--text-dim)', fontSize: 'var(--font-xs)', fontFamily: 'monospace' }}>{t('terminal.continueDisplay')}</span>
          )}
        </div>
      )}
    </div>
  );
});

export default XTermView;
