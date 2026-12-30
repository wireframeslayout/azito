import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { BROWSER_CLOSED_CLOSE_CODE, handleBrowserConnection } from '../browserHandler';
import type { BrowserSessionManager } from '../../BrowserSessionManager';

// Minimal fake satisfying the subset of the 'ws' WebSocket API this handler
// uses: on('message'|'close'), send(), readyState/OPEN, close().
class FakeWebSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: string[] = [];
  closeCode: number | undefined;
  closeReason: string | undefined;
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.closeCode = code;
    this.closeReason = reason;
    this.readyState = 3;
    this.emit('close');
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function makeFakePage() {
  return {
    lastFrame: null,
    lastUrl: null,
    loading: false,
    incrementClient: vi.fn(),
    decrementClient: vi.fn(),
    onFrame: vi.fn(() => () => {}),
    onUrl: vi.fn(() => () => {}),
    onLoading: vi.fn(() => () => {}),
    onPeerCursor: vi.fn(() => () => {}),
    onPeerLeft: vi.fn(() => () => {}),
    emitPeerLeft: vi.fn(),
    emitPeerCursor: vi.fn(),
    getCursorAt: vi.fn(async () => 'default'),
    isFocusedElementEditable: vi.fn(async () => false),
    dispatchInput: vi.fn(async (_input: unknown) => {}),
    onDialog: vi.fn(() => () => {}),
    onDialogDismissed: vi.fn(() => () => {}),
    respondToDialog: vi.fn(),
    onFileChooser: vi.fn(() => () => {}),
    onFileChooserDismissed: vi.fn(() => () => {}),
    respondToFileChooser: vi.fn(),
    onAuth: vi.fn(() => () => {}),
    onAuthDismissed: vi.fn(() => () => {}),
    respondToAuth: vi.fn(),
    cancelAuth: vi.fn(),
    pendingDialog: null as { type: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string; defaultValue: string } | null,
    pendingFileChooser: null as { multiple: boolean } | null,
    pendingAuth: null as { origin: string } | null,
  };
}

function makeFakeSession(page: ReturnType<typeof makeFakePage>) {
  const browserClosedListeners = new Set<() => void>();
  return {
    checkGroupIdle: vi.fn(),
    incrementGroupClient: vi.fn(),
    decrementGroupClient: vi.fn(),
    listGroupTabs: vi.fn((_groupId: string): { tabId: string; url: string | null; loading: boolean; title: string | null }[] => []),
    onGroupTabsChanged: vi.fn((_listener: (groupId: string) => void) => () => {}),
    onBrowserClosed: vi.fn((listener: () => void) => {
      browserClosedListeners.add(listener);
      return () => browserClosedListeners.delete(listener);
    }),
    emitBrowserClosed: () => { for (const listener of browserClosedListeners) listener(); },
    getPage: vi.fn((_groupId: string, _tabId: string): ReturnType<typeof makeFakePage> | undefined => undefined),
    getOrCreatePage: vi.fn(async (_groupId: string, _tabId: string) => page),
    closePage: vi.fn(async (_groupId: string, _tabId: string) => {}),
  };
}


function makeRestoreHandle(overrides: {
  tabs?: string[];
  waitForTab?: (tabId: string) => Promise<void>;
  waitForCreation?: () => Promise<void>;
} = {}) {
  const tabs = new Set(overrides.tabs ?? []);
  return {
    hasTab: (tabId: string) => tabs.has(tabId),
    waitForTab: overrides.waitForTab ?? (() => Promise.resolve()),
    waitForCreation: overrides.waitForCreation ?? (() => Promise.resolve()),
  };
}

describe('handleBrowserConnection — message buffering before the page is ready', () => {
  it('does not subscribe or start page setup when the socket closed before the session resolved', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const ready = deferred<typeof session>();
    const manager = {
      listGroupTabs: vi.fn((_session: typeof session, _server: string, group: string) => _session.listGroupTabs(group)),
      getOrCreate: vi.fn(() => ready.promise),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(ws as unknown as WebSocket, manager as unknown as BrowserSessionManager, 'test-server', 'group-a', 'tab-a');
    ws.close();
    ready.resolve(session);
    await vi.waitFor(() => expect(manager.checkIdle).toHaveBeenCalled());

    expect(session.onBrowserClosed).not.toHaveBeenCalled();
    expect(manager.restoreGroupIfEmpty).not.toHaveBeenCalled();
    expect(session.getOrCreatePage).not.toHaveBeenCalled();
  });

  it('closes every viewer with the browser-closed reason and unsubscribes on close', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const manager = {
      listGroupTabs: vi.fn((_session: typeof session, _server: string, group: string) => _session.listGroupTabs(group)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const first = new FakeWebSocket();
    const second = new FakeWebSocket();
    handleBrowserConnection(first as unknown as WebSocket, manager as unknown as BrowserSessionManager, 'test-server', 'group-a', 'tab-a');
    handleBrowserConnection(second as unknown as WebSocket, manager as unknown as BrowserSessionManager, 'test-server', 'group-a', 'tab-a');
    await vi.waitFor(() => expect(page.incrementClient).toHaveBeenCalledTimes(2));

    session.emitBrowserClosed();

    expect(first.closeCode).toBe(BROWSER_CLOSED_CLOSE_CODE);
    expect(first.closeReason).toBe('browser_closed');
    expect(second.closeCode).toBe(BROWSER_CLOSED_CLOSE_CODE);
    expect(second.closeReason).toBe('browser_closed');
    expect(page.decrementClient).toHaveBeenCalledTimes(2);
    session.emitBrowserClosed();
    expect(page.decrementClient).toHaveBeenCalledTimes(2);
  });

  // Regression: the client sends its initial `resize` immediately after the
  // WS opens, well before browserSessionManager.getOrCreate()/
  // session.getOrCreatePage() resolve. The old code only registered
  // ws.on('message', ...) inside that resolved .then(), so this early
  // resize was silently dropped — leaving the remote viewport at its
  // default 1024x720 (visible as a stretched/wrong aspect ratio) until an
  // unrelated resize happened to land after the handler was attached.
  it('delivers a resize sent before getOrCreate() resolves to page.dispatchInput once the page is ready', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const ready = deferred<typeof session>();

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(() => ready.promise),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    // Sent while getOrCreate() is still pending — must not be lost.
    ws.emit('message', JSON.stringify({ type: 'resize', width: 800, height: 600 }));
    expect(page.dispatchInput).not.toHaveBeenCalled();

    ready.resolve(session);
    await vi.waitFor(() => {
      expect(page.dispatchInput).toHaveBeenCalledTimes(1);
    });

    expect(page.dispatchInput).toHaveBeenCalledWith({ type: 'resize', width: 800, height: 600 });
  });

  it('preserves arrival order across buffered and post-ready messages', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const ready = deferred<typeof session>();

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(() => ready.promise),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    ws.emit('message', JSON.stringify({ type: 'resize', width: 800, height: 600 }));
    ws.emit('message', JSON.stringify({ type: 'reload' }));

    ready.resolve(session);
    await vi.waitFor(() => {
      expect(page.dispatchInput).toHaveBeenCalledTimes(2);
    });

    expect(page.dispatchInput.mock.calls[0][0]).toEqual({ type: 'resize', width: 800, height: 600 });
    expect(page.dispatchInput.mock.calls[1][0]).toEqual({ type: 'reload' });

    // Messages arriving after the page is ready go straight through too.
    ws.emit('message', JSON.stringify({ type: 'back' }));
    await vi.waitFor(() => {
      expect(page.dispatchInput).toHaveBeenCalledTimes(3);
    });
    expect(page.dispatchInput.mock.calls[2][0]).toEqual({ type: 'back' });
  });

  it('discards the buffer instead of delivering it if the socket closes before the page is ready', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const ready = deferred<typeof session>();

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(() => ready.promise),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    ws.emit('message', JSON.stringify({ type: 'resize', width: 800, height: 600 }));
    ws.close();

    ready.resolve(session);
    // Give the resolved chain a chance to run; since `closed` is true it
    // takes the early-return branch and must not process the buffer.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(page.dispatchInput).not.toHaveBeenCalled();
  });
});

describe('handleBrowserConnection — IME composition cleanup on disconnect', () => {
  // Regression: a WS drop, tab switch, or unmount mid-composition never
  // fires compositionend, so without explicit cleanup the remote page would
  // be left with a stray unconfirmed preedit forever (visible to other
  // viewers and interfering with subsequent input).
  it('sends an empty composition to dispatchInput on close when a composition was left pending', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    ws.emit('message', JSON.stringify({ type: 'composition', text: 'あい', selectionStart: 2, selectionEnd: 2 }));
    await vi.waitFor(() => {
      expect(page.dispatchInput).toHaveBeenCalledTimes(1);
    });

    ws.close();

    expect(page.dispatchInput).toHaveBeenCalledTimes(2);
    expect(page.dispatchInput).toHaveBeenLastCalledWith({
      type: 'composition', text: '', selectionStart: 0, selectionEnd: 0,
    });
  });

  it('does not send a cleanup composition on close once insertText has confirmed it', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    ws.emit('message', JSON.stringify({ type: 'composition', text: 'あい', selectionStart: 2, selectionEnd: 2 }));
    ws.emit('message', JSON.stringify({ type: 'insertText', text: 'あい' }));
    await vi.waitFor(() => {
      expect(page.dispatchInput).toHaveBeenCalledTimes(2);
    });

    ws.close();

    expect(page.dispatchInput).toHaveBeenCalledTimes(2);
  });
});

// #401（キーボードトグル導入）までの暫定対応: タッチのタップ時にクライアントが
// 送る {type:'queryEditable'} は dispatchInput へ流さず、page.isFocusedElementEditable()
// の結果を {type:'editable'} として直接応答する。
describe('handleBrowserConnection — queryEditable (#401 keyboard-toggle interim)', () => {
  it('responds with {type:"editable"} reflecting page.isFocusedElementEditable(), without calling dispatchInput', async () => {
    const page = makeFakePage();
    page.isFocusedElementEditable.mockResolvedValue(true);
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    ws.emit('message', JSON.stringify({ type: 'queryEditable', requestId: 7 }));

    await vi.waitFor(() => {
      expect(page.isFocusedElementEditable).toHaveBeenCalledTimes(1);
    });
    expect(page.dispatchInput).not.toHaveBeenCalled();

    const editableMsg = ws.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'editable');
    expect(editableMsg).toEqual({ type: 'editable', editable: true, requestId: 7 });
  });

  it('responds with editable:false when isFocusedElementEditable() resolves false', async () => {
    const page = makeFakePage();
    page.isFocusedElementEditable.mockResolvedValue(false);
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    ws.emit('message', JSON.stringify({ type: 'queryEditable', requestId: 3 }));

    await vi.waitFor(() => {
      expect(page.isFocusedElementEditable).toHaveBeenCalledTimes(1);
    });

    const editableMsg = ws.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'editable');
    expect(editableMsg).toEqual({ type: 'editable', editable: false, requestId: 3 });
  });

  it('discards a stale response once a newer queryEditable has arrived on the same connection (latest-only)', async () => {
    const page = makeFakePage();
    const deferredEditable = deferred<boolean>();
    page.isFocusedElementEditable
      .mockImplementationOnce(() => deferredEditable.promise)
      .mockImplementationOnce(async () => true);
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    // First tap's query is still pending (resolves later); a second tap's
    // query is sent (and resolves) before it. Only the second (latest)
    // request's answer must ever reach the client — the first's, once
    // superseded, is discarded even though its evaluation still ran.
    ws.emit('message', JSON.stringify({ type: 'queryEditable', requestId: 1 }));
    ws.emit('message', JSON.stringify({ type: 'queryEditable', requestId: 2 }));

    await vi.waitFor(() => {
      const msg = ws.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'editable' && m.requestId === 2);
      expect(msg).toEqual({ type: 'editable', editable: true, requestId: 2 });
    });

    deferredEditable.resolve(false);
    // Give the (now-stale) first request's .then() a chance to run; its
    // response must never be sent.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const staleMsg = ws.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'editable' && m.requestId === 1);
    expect(staleMsg).toBeUndefined();
  });

  it('ignores queryEditable with a non-integer requestId', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    for (const badRequestId of [1.5, NaN, Infinity, '1' as unknown as number, null as unknown as number]) {
      ws.emit('message', JSON.stringify({ type: 'queryEditable', requestId: badRequestId }));
    }
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    expect(page.isFocusedElementEditable).not.toHaveBeenCalled();
    expect(ws.sent.map((s) => JSON.parse(s)).some((m) => m.type === 'editable')).toBe(false);
  });
});

describe('handleBrowserConnection — filechooser forwarding', () => {
  it('forwards filechooser event from page to WS client', async () => {
    const page = makeFakePage();
    let capturedListener: ((info: { multiple: boolean }) => void) | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (page.onFileChooser as any).mockImplementation((listener: (info: { multiple: boolean }) => void) => {
      capturedListener = listener;
      return () => {};
    });
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    await vi.waitFor(() => expect(capturedListener).not.toBeNull());

    capturedListener!({ multiple: true });

    const fcMsg = ws.sent.map((s) => JSON.parse(s)).find((m) => m.type === 'filechooser');
    expect(fcMsg).toEqual({ type: 'filechooser', multiple: true });
  });

  it('forwards filechooser-response from WS to page.respondToFileChooser', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    const files = [{ name: 'img.png', mimeType: 'image/png', base64: 'abc123' }];
    ws.emit('message', JSON.stringify({ type: 'filechooser-response', files }));

    await vi.waitFor(() => {
      expect(page.respondToFileChooser).toHaveBeenCalledWith(files);
    });
    expect(page.dispatchInput).not.toHaveBeenCalled();
  });

  it('sends empty array when filechooser-response has no files field', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    ws.emit('message', JSON.stringify({ type: 'filechooser-response' }));

    await vi.waitFor(() => {
      expect(page.respondToFileChooser).toHaveBeenCalledWith([]);
    });
  });
});

describe('handleBrowserConnection — resume for a tab closed while disconnected', () => {
  it('sends only the remaining tabs and does not create the page when resume=1 and the tab is gone', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const remaining = [{ tabId: 't2', url: 'https://t2.test/', loading: false, title: null }];
    session.getPage.mockReturnValue(undefined);
    session.listGroupTabs.mockReturnValue(remaining);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
      undefined,
      true,
    );

    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 0));

    expect(session.getOrCreatePage).not.toHaveBeenCalled();
    expect(page.incrementClient).not.toHaveBeenCalled();
    expect(ws.sent.map((s) => JSON.parse(s))).toEqual([{ type: 'tabs', tabs: remaining }]);
  });

  it('still creates the page on resume=1 when no tab is left in the group', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    session.getPage.mockReturnValue(undefined);
    session.listGroupTabs.mockReturnValue([]);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
      undefined,
      true,
    );

    await vi.waitFor(() => expect(page.incrementClient).toHaveBeenCalled());
    expect(session.getOrCreatePage).toHaveBeenCalledWith('group-a', 'tab-a');
    expect(ws.sent.map((s) => JSON.parse(s)).some((m) => m.type === 'tabs')).toBe(true);
  });

  it('waits for a restored tab to be created (not for its navigation) before attaching', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    session.getPage.mockReturnValue(undefined);
    const tabReady = deferred<void>();
    const waitForTab = vi.fn(() => tabReady.promise);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle({ tabs: ['t2'], waitForTab })),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      't2',
      undefined,
      true,
    );

    await vi.waitFor(() => expect(waitForTab).toHaveBeenCalledWith('t2'));
    expect(session.getOrCreatePage).not.toHaveBeenCalled();
    tabReady.resolve();
    await vi.waitFor(() => expect(page.incrementClient).toHaveBeenCalled());
    expect(session.getOrCreatePage).toHaveBeenCalledWith('group-a', 't2');
  });

  it('returns the list instead of recreating when a restored tab is closed while waiting', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const remaining = [{ tabId: 't2', url: 'https://t2.test/', loading: false, title: null }];
    session.getPage.mockReturnValue(undefined);
    session.listGroupTabs.mockReturnValue(remaining);
    const tabReady = deferred<void>();
    const waitForTab = vi.fn(() => tabReady.promise);
    const hasTab = vi.fn()
      .mockReturnValueOnce(true)
      .mockReturnValue(false);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => ({
        hasTab,
        waitForTab,
        waitForCreation: () => Promise.resolve(),
      })),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      't1',
    );

    await vi.waitFor(() => expect(waitForTab).toHaveBeenCalledWith('t1'));
    expect(session.getOrCreatePage).not.toHaveBeenCalled();
    tabReady.resolve();
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(0));

    expect(session.getOrCreatePage).not.toHaveBeenCalled();
    expect(page.incrementClient).not.toHaveBeenCalled();
    expect(ws.sent.map((s) => JSON.parse(s))).toEqual([{ type: 'tabs', tabs: remaining }]);
  });

  it('sends the tab list in the order returned by the manager', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    session.listGroupTabs.mockReturnValue([
      { tabId: 't2', url: 'https://t2.test/', loading: false, title: null },
      { tabId: 't1', url: 'https://t1.test/', loading: false, title: null },
    ]);
    const ordered = [
      { tabId: 't1', url: 'https://t1.test/', loading: false, title: null },
      { tabId: 't2', url: 'https://t2.test/', loading: false, title: null },
    ];

    const manager = {
      listGroupTabs: vi.fn(() => ordered),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(0));
    expect(ws.sent.map((s) => JSON.parse(s))).toContainEqual({ type: 'tabs', tabs: ordered });
  });

  it('resume for a tab not in the saved tabs waits for creation and returns the restored tabs', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const restored = [
      { tabId: 't1', url: 'https://t1.test/', loading: false, title: null },
      { tabId: 't2', url: 'https://t2.test/', loading: false, title: null },
    ];
    session.getPage.mockReturnValue(undefined);
    session.listGroupTabs.mockReturnValue([]);
    let tabsReady = false;
    const created = deferred<void>();

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle({
        tabs: ['t1', 't2'],
        waitForCreation: () => created.promise.then(() => {
          tabsReady = true;
          session.listGroupTabs.mockReturnValue(restored);
        }),
      })),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'closed-tab',
      undefined,
      true,
    );

    await new Promise((r) => setTimeout(r, 10));
    expect(ws.sent).toEqual([]);
    created.resolve();
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(0));
    expect(tabsReady).toBe(true);
    expect(session.getOrCreatePage).not.toHaveBeenCalled();
    expect(page.incrementClient).not.toHaveBeenCalled();
    expect(ws.sent.map((s) => JSON.parse(s))).toEqual([{ type: 'tabs', tabs: restored }]);
  });

  it('a resume connection for a closed tab receives later tab-list changes and unsubscribes on close', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const remaining = [{ tabId: 't2', url: 'https://t2.test/', loading: false, title: null }];
    const updated = [
      ...remaining,
      { tabId: 't3', url: 'https://t3.test/', loading: false, title: null },
    ];
    session.getPage.mockReturnValue(undefined);
    session.listGroupTabs.mockReturnValue(remaining);
    let listener: ((groupId: string) => void) | null = null;
    const unsubscribe = vi.fn();
    session.onGroupTabsChanged.mockImplementation((l: (groupId: string) => void) => {
      listener = l;
      return unsubscribe;
    });

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'closed-tab',
      undefined,
      true,
    );

    await vi.waitFor(() => expect(ws.sent.length).toBe(1));
    expect(listener).not.toBeNull();
    session.listGroupTabs.mockReturnValue(updated);
    listener!('group-a');
    expect(ws.sent.map((s) => JSON.parse(s))).toEqual([
      { type: 'tabs', tabs: remaining },
      { type: 'tabs', tabs: updated },
    ]);
    ws.close();
    expect(unsubscribe).toHaveBeenCalled();
    expect(session.checkGroupIdle).toHaveBeenCalled();
  });

  it('creates the page normally when resume is not set even if other tabs exist', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    session.getPage.mockReturnValue(undefined);
    session.listGroupTabs.mockReturnValue([{ tabId: 't2', url: null, loading: false, title: null }]);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    await vi.waitFor(() => expect(page.incrementClient).toHaveBeenCalled());
    expect(session.getOrCreatePage).toHaveBeenCalledWith('group-a', 'tab-a');
  });
});

describe('handleBrowserConnection — pending prompts replay', () => {
  it('resends a dialog, auth and filechooser still waiting for an answer right after connecting', async () => {
    const page = makeFakePage();
    page.pendingDialog = { type: 'confirm', message: 'Leave?', defaultValue: '' };
    page.pendingAuth = { origin: 'https://example.test' };
    page.pendingFileChooser = { multiple: true };
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    await vi.waitFor(() => {
      const types = ws.sent.map((s) => JSON.parse(s).type);
      expect(types).toContain('dialog');
    });
    const messages = ws.sent.map((s) => JSON.parse(s));
    expect(messages.find((m) => m.type === 'dialog')).toEqual({
      type: 'dialog',
      dialogType: 'confirm',
      message: 'Leave?',
      defaultValue: '',
    });
    expect(messages.find((m) => m.type === 'auth')).toEqual({ type: 'auth', origin: 'https://example.test' });
    expect(messages.find((m) => m.type === 'filechooser')).toEqual({ type: 'filechooser', multiple: true });
  });

  it('sends no prompt messages when nothing is waiting', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );

    await vi.waitFor(() => expect(page.incrementClient).toHaveBeenCalled());
    const types = ws.sent.map((s) => JSON.parse(s).type);
    expect(types).not.toContain('dialog');
    expect(types).not.toContain('auth');
    expect(types).not.toContain('filechooser');
  });
});

describe('handleBrowserConnection — restore interaction', () => {
  it('records a user navigation before dispatching it so pending restore navigation yields', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const order: string[] = [];
    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(() => { order.push('note'); }),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    page.dispatchInput.mockImplementation(async () => { order.push('dispatch'); });
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      't2',
    );
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(0));
    ws.emit('message', JSON.stringify({ type: 'navigate', url: 'https://user.test/' }));

    await vi.waitFor(() => expect(page.dispatchInput).toHaveBeenCalledWith({ type: 'navigate', url: 'https://user.test/' }));
    expect(manager.noteUserNavigation).toHaveBeenCalledWith('test-server', 'group-a', 't2');
    expect(order).toEqual(['note', 'dispatch']);
  });

  it('removes a closed tab from the restore table and snapshot before closing the page', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const order: string[] = [];
    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle()),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(() => { order.push('note'); }),
      checkIdle: vi.fn(),
    };
    session.closePage.mockImplementation(async () => { order.push('close'); });
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      't1',
    );
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThan(0));
    ws.emit('message', JSON.stringify({ type: 'closeTab', tabId: 't1' }));

    await vi.waitFor(() => expect(session.closePage).toHaveBeenCalledWith('group-a', 't1'));
    expect(manager.noteTabClosed).toHaveBeenCalledWith('test-server', 'group-a', 't1');
    expect(order).toEqual(['note', 'close']);
  });
});

describe('handleBrowserConnection — restore scenarios', () => {
  it('after a hub restart, resume for closed t3 and a t1 connection arriving together give t3 the t1/t2 list', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const restored = [
      { tabId: 't1', url: 'https://t1.test/', loading: false, title: null },
      { tabId: 't2', url: 'https://t2.test/', loading: false, title: null },
    ];
    let ready = false;
    const created = deferred<void>();
    const creation = created.promise.then(() => { ready = true; });
    session.getPage.mockImplementation((_group: string, tabId: string) => (tabId === 't1' ? page : undefined));
    session.listGroupTabs.mockImplementation(() => (ready ? restored : []));

    const manager = {
      listGroupTabs: vi.fn((_session: { listGroupTabs: (g: string) => unknown }, _server: string, g: string) => _session.listGroupTabs(g)),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => makeRestoreHandle({
        tabs: ['t1', 't2'],
        waitForTab: (tabId: string) => (tabId === 't1' ? creation : Promise.resolve()),
        waitForCreation: () => creation,
      })),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };

    const wsT3 = new FakeWebSocket();
    const wsT1 = new FakeWebSocket();
    handleBrowserConnection(wsT3 as unknown as WebSocket, manager as unknown as BrowserSessionManager, 'test-server', 'group-a', 't3', undefined, true);
    handleBrowserConnection(wsT1 as unknown as WebSocket, manager as unknown as BrowserSessionManager, 'test-server', 'group-a', 't1');

    await new Promise((r) => setTimeout(r, 10));
    expect(wsT3.sent).toEqual([]);
    expect(page.incrementClient).not.toHaveBeenCalled();

    created.resolve();
    await vi.waitFor(() => expect(page.incrementClient).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(wsT3.sent.length).toBeGreaterThan(0));

    expect(session.getOrCreatePage).toHaveBeenCalledWith('group-a', 't1');
    expect(session.getOrCreatePage).not.toHaveBeenCalledWith('group-a', 't3');
    expect(wsT3.sent.map((s) => JSON.parse(s))).toEqual([{ type: 'tabs', tabs: restored }]);
  });
});

describe('handleBrowserConnection — the last tab closed while its restore is awaited', () => {
  it('creates a new page instead of sending an empty list', async () => {
    const page = makeFakePage();
    const session = makeFakeSession(page);
    const creation = deferred<void>();
    const tabs = new Set(['tab-a']);
    const manager = {
      listGroupTabs: vi.fn(() => []),
      getOrCreate: vi.fn(async () => session),
      restoreGroupIfEmpty: vi.fn(() => ({
        hasTab: (tabId: string) => tabs.has(tabId),
        waitForTab: () => creation.promise,
        waitForCreation: () => creation.promise,
      })),
      noteUserNavigation: vi.fn(),
      noteTabClosed: vi.fn(),
      checkIdle: vi.fn(),
    };
    const ws = new FakeWebSocket();

    handleBrowserConnection(
      ws as unknown as WebSocket,
      manager as unknown as BrowserSessionManager,
      'test-server',
      'group-a',
      'tab-a',
    );
    await new Promise((r) => setTimeout(r, 0));
    tabs.delete('tab-a');
    creation.resolve();

    await vi.waitFor(() => {
      expect(session.getOrCreatePage).toHaveBeenCalledWith('group-a', 'tab-a');
    });
  });
});
