import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BrowserView from './BrowserView';

interface FakeSocket {
  readyState: number;
  sent: any[];
  closed: boolean;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event: { code?: number }) => void) | null;
}

interface FakeOpen {
  params: Record<string, string>;
  canceled: boolean;
  socket: FakeSocket | null;
  deliver(): FakeSocket;
  fail(refused?: boolean): void;
}

const mocks = vi.hoisted(() => ({ opens: [] as FakeOpen[], toast: vi.fn() }));

function makeSocket(): FakeSocket {
  const socket: FakeSocket = {
    readyState: 1,
    sent: [],
    closed: false,
    send(data: string) { socket.sent.push(JSON.parse(data)); },
    close() { socket.readyState = 3; socket.closed = true; },
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
  };
  return socket;
}

vi.mock('../api/wsUrl', () => ({
  openSocket: (
    params: Record<string, string>,
    handlers: { onSocket: (socket: FakeSocket) => void; onFailure: (refused: boolean) => void },
  ) => {
    const entry: FakeOpen = {
      params,
      canceled: false,
      socket: null,
      deliver() {
        const socket = makeSocket();
        entry.socket = socket;
        handlers.onSocket(socket);
        return socket;
      },
      fail(refused = false) { handlers.onFailure(refused); },
    };
    mocks.opens.push(entry);
    return () => { entry.canceled = true; };
  },
}));
vi.mock('../api/contractClient', () => ({ callApi: vi.fn() }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('react-i18next', () => {
  const t = (key: string, o?: { serverName?: string }) => (o?.serverName ? `${key} ${o.serverName}` : key);
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }), initReactI18next: { type: '3rdParty', init() {} } };
});

beforeEach(() => {
  mocks.opens.length = 0;
  vi.useFakeTimers();
  document.body.style.visibility = '';
  document.body.className = '';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  Object.defineProperty(HTMLElement.prototype, 'checkVisibility', {
    configurable: true,
    value() { return document.body.style.visibility !== 'hidden'; },
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  HTMLCanvasElement.prototype.getContext = () => null;
  HTMLElement.prototype.scrollIntoView = () => {};
  HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1024, height: 720, right: 1024, bottom: 720, x: 0, y: 0, toJSON() {} });
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get: () => document.body });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'visibilityState');
  Reflect.deleteProperty(HTMLElement.prototype, 'checkVisibility');
});

const lastOpen = () => mocks.opens[mocks.opens.length - 1];
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

function deliver(socketEntry = lastOpen()): FakeSocket {
  let socket!: FakeSocket;
  act(() => { socket = socketEntry.deliver(); });
  return socket;
}

function onOpen(socket: FakeSocket): void {
  act(() => { socket.onopen?.(); });
}

function receive(socket: FakeSocket, msg: unknown): void {
  act(() => { socket.onmessage?.({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) }); });
}

function drop(socket: FakeSocket, code = 1006): void {
  act(() => {
    socket.readyState = 3;
    socket.onclose?.({ code });
  });
}

function openFirst(): FakeSocket {
  render(<BrowserView serverName="srv" groupId="g1" />);
  const socket = deliver();
  onOpen(socket);
  return socket;
}

const canvas = () => document.querySelector('canvas') as HTMLCanvasElement;
const address = () => screen.getByLabelText('URL') as HTMLInputElement;
const tab = (tabId: string, over: Record<string, unknown> = {}) => ({ tabId, url: `https://${tabId}.test/p`, title: null, loading: false, ...over });

/** A file input whose files empty when value is cleared, like a real one. */
function installFilePicker(input: HTMLInputElement) {
  let value = '';
  let files: File[] = [];
  Object.defineProperty(input, 'value', {
    configurable: true,
    get: () => value,
    set: (next: string) => {
      value = next;
      if (next === '') files = [];
    },
  });
  Object.defineProperty(input, 'files', { configurable: true, get: () => files });
  return {
    select(...selected: File[]) {
      files = selected;
      value = `C:\\fakepath\\${selected[0]?.name ?? ''}`;
    },
  };
}

function setDocumentVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

describe('共有ブラウザのつなぎ直し', () => {
  it('shows the browser-closed reason and only opens again after the user asks', () => {
    const socket = openFirst();

    drop(socket, 4001);

    expect(screen.getByRole('alert')).toHaveTextContent('connection.browserClosed');
    expect(screen.getByRole('button', { name: 'connection.openAgain' })).toBeInTheDocument();
    advance(60_000);
    expect(mocks.opens).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'connection.openAgain' }));
    expect(mocks.opens).toHaveLength(2);
  });

  it('一時的に切れたら 1 秒後から間を延ばして試し、つながったら最初に戻す', () => {
    const s1 = openFirst();
    const params = mocks.opens[0].params;
    expect(params).toEqual({ mode: 'browser', server: 'srv', group: 'g1', page: 't1' });
    receive(s1, { type: 'tabs', tabs: [tab('t1')] });
    drop(s1);
    expect(screen.getByRole('status')).toHaveTextContent('connection.reconnecting');

    advance(999);
    expect(mocks.opens).toHaveLength(1);
    advance(1);
    expect(mocks.opens).toHaveLength(2);
    expect(mocks.opens[1].params).toEqual({ ...params, resume: '1' });

    // 切符は試すたびに取り直す（openSocket を毎回呼ぶ）。
    for (const delay of [2000, 4000, 8000, 15000, 15000]) {
      const socket = deliver();
      drop(socket);
      const before = mocks.opens.length;
      advance(delay - 1);
      expect(mocks.opens).toHaveLength(before);
      advance(1);
      expect(mocks.opens).toHaveLength(before + 1);
    }

    // 5 秒以上つながっていれば、切れたあとは 1 秒に戻る。
    const stable = deliver();
    onOpen(stable);
    advance(5000);
    drop(stable);
    const beforeDrop = mocks.opens.length;
    advance(999);
    expect(mocks.opens).toHaveLength(beforeDrop);
    advance(1);
    expect(mocks.opens).toHaveLength(beforeDrop + 1);
  });

  it('ハブが止まっている・更新中は見えている間試し続け、間隔は 15 秒で頭打ち', () => {
    render(<BrowserView serverName="srv" groupId="g1" />);
    act(() => { lastOpen().fail(false); });
    const delays = [1000, 2000, 4000, 8000, 15000, 15000, 15000, 15000, 15000, 15000];
    for (const delay of delays) {
      const before = mocks.opens.length;
      advance(delay - 1);
      expect(mocks.opens).toHaveLength(before);
      advance(1);
      expect(mocks.opens).toHaveLength(before + 1);
      act(() => { lastOpen().fail(false); });
    }
    expect(mocks.opens.length).toBeGreaterThan(8);
  });

  it('切符が拒否されたら試し続けず理由と「もう一度つなぐ」を出し、押すと再接続する', () => {
    render(<BrowserView serverName="srv" groupId="g1" />);
    act(() => { lastOpen().fail(true); });
    advance(60000);
    expect(mocks.opens).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('connection.refused');

    fireEvent.click(screen.getByRole('button', { name: 'connection.retry' }));
    expect(mocks.opens).toHaveLength(2);
    const retried = deliver();
    onOpen(retried);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTitle('connection.connected')).toBeInTheDocument();
  });

  it('サーバーが無いと断られたら試し続けず理由を出す', () => {
    const socket = openFirst();
    receive(socket, { error: 'Server not found' });
    drop(socket);
    advance(60000);
    expect(mocks.opens).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('connection.serverNotFound');
    expect(screen.getByRole('button', { name: 'connection.retry' })).toBeInTheDocument();
  });

  it('close code 1008 で断られたら試し続けず理由を出す', () => {
    const socket = openFirst();
    drop(socket, 1008);
    advance(60000);
    expect(mocks.opens).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('connection.refused');
  });

  it('ブラウザが起動できない（type:error）なら試し続けず、表示のまま「もう一度つなぐ」を出す', () => {
    const socket = openFirst();
    receive(socket, { type: 'error', message: 'chromium is missing' });
    drop(socket);
    advance(60000);
    expect(mocks.opens).toHaveLength(1);
    expect(screen.getByText('chromium is missing').style.color).toBe('var(--danger)');
    fireEvent.click(screen.getByRole('button', { name: 'connection.retry' }));
    expect(mocks.opens).toHaveLength(2);
    const retried = deliver();
    onOpen(retried);
    expect(screen.queryByText('chromium is missing')).toBeNull();
  });

  it.each([['linux', 'connection.runtimeMissing'], ['win32', 'connection.runtimeMissingWindows']] as const)('Chromium が無い（%s）ときは入れ方を案内し、元の文は「詳細」に入れる', (hostPlatform, guidance) => {
    render(<BrowserView serverName="local" groupId="g1" initialTabId="t1" />);
    const socket = openFirst();
    receive(socket, { type: 'error', code: 'browser_runtime_missing', hostPlatform, playwrightVersion: '1.2.3', message: "Executable doesn't exist at /x" });
    expect(screen.getByRole('alert').firstElementChild).toHaveTextContent(new RegExp(`^${guidance}$`));
    expect(screen.getByText("Executable doesn't exist at /x").closest('details')).not.toHaveAttribute('open');
  });

  it('つなぎ直しを待っている間にタブを切り替えると前の予定を取り消し、前のタブの絵や URL を混ぜない', () => {
    const view = render(<BrowserView serverName="srv" groupId="g1" />);
    const socket = deliver();
    onOpen(socket);
    receive(socket, { type: 'tabs', tabs: [tab('t1'), tab('t2')] });
    receive(socket, { type: 'url', url: 'https://t1.test/p' });
    drop(socket);

    fireEvent.click(screen.getByRole('button', { name: /t2\.test\/p/ }));
    expect(mocks.opens).toHaveLength(2);
    expect(mocks.opens[1].params.page).toBe('t2');
    expect(address().value).toBe('');

    // 前のタブのソケットから遅れて届いたメッセージと close は捨てる。
    act(() => {
      socket.onmessage?.({ data: JSON.stringify({ type: 'url', url: 'https://old.test/' }) });
      socket.onclose?.({ code: 1006 });
    });
    advance(30000);
    expect(mocks.opens).toHaveLength(2);
    expect(address().value).toBe('');
    view.unmount();
  });

  it('閉じている（アンマウント）間に予定が残らない', () => {
    const view = render(<BrowserView serverName="srv" groupId="g1" />);
    const socket = deliver();
    onOpen(socket);
    drop(socket);
    view.unmount();
    advance(60000);
    expect(mocks.opens).toHaveLength(1);
  });

  it('切れている間に見ていたタブがなくなったら、resume=1 の問い合わせにサーバーが tabs だけを返し、残っている最初のタブへ移る', () => {
    const socket = openFirst();
    receive(socket, { type: 'tabs', tabs: [tab('t1'), tab('t2')] });
    drop(socket);
    advance(1000);
    expect(mocks.opens).toHaveLength(2);
    expect(mocks.opens[1].params).toMatchObject({ page: 't1', resume: '1' });

    const reconnected = deliver();
    onOpen(reconnected);
    // ページを作らず、tabs だけを返す（browserHandler.ts の実際の応答）。
    receive(reconnected, { type: 'tabs', tabs: [tab('t2')] });

    expect(mocks.opens).toHaveLength(3);
    expect(mocks.opens[2].params).toMatchObject({ page: 't2', resume: '1' });
    const switched = deliver();
    onOpen(switched);
    expect(reconnected.closed).toBe(true);
  });

  it('ダイアログは切れたら閉じ、再接続後はサーバーの今の状態に従う', () => {
    const socket = openFirst();
    receive(socket, { type: 'dialog', dialogType: 'confirm', message: 'Leave?', defaultValue: '' });
    expect(screen.getByText('Leave?')).toBeInTheDocument();
    drop(socket);
    expect(screen.queryByText('Leave?')).toBeNull();
    advance(1000);
    const reconnected = deliver();
    onOpen(reconnected);
    receive(reconnected, { type: 'dialog', dialogType: 'confirm', message: 'Still here?', defaultValue: '' });
    expect(screen.getByText('Still here?')).toBeInTheDocument();
  });

  it('ファイル選択は切れたら閉じ、遅れて選ばれても送らず、再接続後は新しく求めてくる', () => {
    const socket = openFirst();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
    const selection = installFilePicker(input);
    receive(socket, { type: 'filechooser', multiple: false });
    expect(picker).toHaveBeenCalledTimes(1);

    drop(socket);
    expect(screen.queryByRole('button', { name: 'fileChooser.select' })).toBeNull();
    const sentBefore = socket.sent.length;
    selection.select(new File(['hi'], 'a.txt', { type: 'text/plain' }));
    fireEvent.change(input);
    expect(socket.sent).toHaveLength(sentBefore);

    advance(1000);
    const reconnected = deliver();
    onOpen(reconnected);
    receive(reconnected, { type: 'filechooser', multiple: true });
    expect(picker).toHaveBeenCalledTimes(2);
    expect(input.multiple).toBe(true);
  });

  it('答え待ちのファイル選択は「ファイルを選ぶ」「取り消す」を出し、押すと開き直す・取り消す', () => {
    const socket = openFirst();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
    const selection = installFilePicker(input);
    receive(socket, { type: 'filechooser', multiple: false });
    expect(picker).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('group', { name: 'fileChooser.prompt' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'fileChooser.select' }));
    expect(picker).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'fileChooser.cancel' }));
    expect(screen.queryByRole('button', { name: 'fileChooser.select' })).toBeNull();
    expect(socket.sent.filter((m) => m.type === 'filechooser-response')).toEqual([
      { type: 'filechooser-response', files: [] },
    ]);
    // 取り消したあとの選択は送らない。
    selection.select(new File(['hi'], 'a.txt', { type: 'text/plain' }));
    fireEvent.change(input);
    expect(socket.sent.filter((m) => m.type === 'filechooser-response')).toHaveLength(1);
  });

  it('filechooser-dismissed が届いたら確認を消し、遅れて選ばれても送らない', () => {
    const socket = openFirst();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
    const selection = installFilePicker(input);
    receive(socket, { type: 'filechooser', multiple: false });
    expect(picker).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('group', { name: 'fileChooser.prompt' })).toBeInTheDocument();

    receive(socket, { type: 'filechooser-dismissed' });
    expect(screen.queryByRole('button', { name: 'fileChooser.select' })).toBeNull();

    selection.select(new File(['hi'], 'a.txt', { type: 'text/plain' }));
    fireEvent.change(input);
    expect(socket.sent.filter((m) => m.type === 'filechooser-response')).toEqual([]);
  });

  it('選んだファイルの中身がファイル選択の応答として送られる', async () => {
    vi.useRealTimers();
    const socket = openFirst();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
    const selection = installFilePicker(input);
    receive(socket, { type: 'filechooser', multiple: false });
    expect(picker).toHaveBeenCalledTimes(1);

    selection.select(new File(['hello'], 'a.txt', { type: 'text/plain' }));
    fireEvent.change(input);

    await vi.waitFor(() => {
      expect(socket.sent.some((m) => m.type === 'filechooser-response')).toBe(true);
    });
    const response = socket.sent.find((m) => m.type === 'filechooser-response');
    expect(response.files).toEqual([{ name: 'a.txt', mimeType: 'text/plain', base64: btoa('hello') }]);

    // 次に開くときに前の選択は消える。
    expect(input.value).not.toBe('');
    receive(socket, { type: 'filechooser', multiple: false });
    expect(input.value).toBe('');
    expect(Array.from(input.files ?? [])).toEqual([]);
  });

  it.each(['切断', '別のタブ'])('ファイルを読んでいる間に%sになったら、あとの接続へ送らない', async (how) => {
    const readers: Array<{ result: string; onload: (() => void) | null }> = [];
    vi.stubGlobal('FileReader', class {
      result = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() { readers.push(this); }
    });
    const socket = openFirst();
    receive(socket, { type: 'tabs', tabs: [tab('t1'), tab('t2')] });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    vi.spyOn(input, 'click').mockImplementation(() => {});
    const selection = installFilePicker(input);
    receive(socket, { type: 'filechooser', multiple: false });
    selection.select(new File(['secret'], 'a.txt', { type: 'text/plain' }));
    fireEvent.change(input);
    expect(readers).toHaveLength(1);

    if (how === '切断') {
      drop(socket);
      advance(1000);
    } else {
      fireEvent.click(screen.getByRole('button', { name: /t2\.test\/p/ }));
    }
    const next = deliver();
    onOpen(next);
    readers[0].result = `data:text/plain;base64,${btoa('secret')}`;
    await act(async () => {
      readers[0].onload?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(next.sent.filter((m) => m.type === 'filechooser-response')).toEqual([]);
    expect(socket.sent.filter((m) => m.type === 'filechooser-response')).toEqual([]);
  });

  it('隠れているタブでは試さず、見えたらすぐ試す（visibilitychange と MutationObserver が両方来ても 1 回）', async () => {
    const socket = openFirst();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    drop(socket);
    advance(60000);
    expect(mocks.opens).toHaveLength(1);

    await act(async () => {
      setDocumentVisibility('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      document.body.className = 'shown';
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.opens).toHaveLength(2);
  });

  it('ワークスペース上で CSS で隠れている間は試さず、見えたらすぐ試す', async () => {
    const socket = openFirst();
    document.body.style.visibility = 'hidden';
    drop(socket);
    advance(60000);
    expect(mocks.opens).toHaveLength(1);

    await act(async () => {
      document.body.style.visibility = '';
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.opens).toHaveLength(2);
  });

  it('見えている間に関係ない属性が変わっても、待ち時間を飛ばさず予定どおり試す', async () => {
    const socket = openFirst();
    drop(socket);
    advance(400);
    await act(async () => {
      document.body.className = 'layout-changed';
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.opens).toHaveLength(1);
    advance(600);
    expect(mocks.opens).toHaveLength(2);
  });

  it('切符が取れない失敗と close が続けて来ても、予約は 1 つだけ', () => {
    const socket = openFirst();
    drop(socket);
    advance(1000);
    expect(mocks.opens).toHaveLength(2);
    act(() => { lastOpen().fail(false); });
    expect(mocks.opens).toHaveLength(2);
    act(() => {
      lastOpen().fail(false);
      socket.onclose?.({ code: 1006 });
    });
    advance(1999);
    expect(mocks.opens).toHaveLength(2);
    advance(1);
    expect(mocks.opens).toHaveLength(3);
  });

  it('書きかけの URL はつなぎ直しで消えない', () => {
    const socket = openFirst();
    receive(socket, { type: 'url', url: 'https://a.test/' });
    fireEvent.focus(address());
    fireEvent.change(address(), { target: { value: 'typing' } });
    drop(socket);
    advance(1000);
    const reconnected = deliver();
    onOpen(reconnected);
    receive(reconnected, { type: 'url', url: 'https://b.test/' });
    expect(address().value).toBe('typing');
  });

  it('書きかけの URL は欄を離れて戻っても、つなぎ直しで消えない', () => {
    const socket = openFirst();
    receive(socket, { type: 'url', url: 'https://a.test/' });
    fireEvent.focus(address());
    fireEvent.change(address(), { target: { value: 'https://b.test/draft' } });
    fireEvent.blur(address());
    fireEvent.focus(address());
    drop(socket);
    advance(1000);
    const reconnected = deliver();
    onOpen(reconnected);
    receive(reconnected, { type: 'url', url: 'https://a.test/' });
    expect(address().value).toBe('https://b.test/draft');
  });

  it('書きかけの URL は Escape で今の URL に戻し、以後もサーバーの URL に従う', () => {
    const socket = openFirst();
    receive(socket, { type: 'url', url: 'https://a.test/' });
    fireEvent.focus(address());
    fireEvent.change(address(), { target: { value: 'draft' } });
    fireEvent.keyDown(address(), { key: 'Escape' });
    expect(address().value).toBe('https://a.test/');
    receive(socket, { type: 'url', url: 'https://b.test/' });
    expect(address().value).toBe('https://b.test/');
  });

  it('IME の変換中の Escape・Enter は URL 欄の取り消しや移動として扱わない', () => {
    const socket = openFirst();
    receive(socket, { type: 'url', url: 'https://a.test/' });
    fireEvent.focus(address());
    fireEvent.change(address(), { target: { value: 'https://b.test/draft' } });

    fireEvent.keyDown(address(), { key: 'Escape', keyCode: 229 });
    expect(address().value).toBe('https://b.test/draft');

    fireEvent.keyDown(address(), { key: 'Enter', keyCode: 229 });
    expect(socket.sent.some((m) => m.type === 'navigate')).toBe(false);

    fireEvent.keyDown(address(), { key: 'Enter', isComposing: true });
    expect(socket.sent.some((m) => m.type === 'navigate')).toBe(false);

    fireEvent.keyDown(address(), { key: 'Enter' });
    expect(socket.sent.filter((m) => m.type === 'navigate')).toEqual([
      { type: 'navigate', url: 'https://b.test/draft' },
    ]);
  });

  it('サーバーが返したことのあるタブは、切れている間に別のタブへ切り替えても resume=1 を付ける', () => {
    const socket = openFirst();
    receive(socket, { type: 'tabs', tabs: [tab('t1'), tab('t2')] });
    drop(socket);

    fireEvent.click(screen.getByRole('button', { name: /t2\.test\/p/ }));
    expect(mocks.opens).toHaveLength(2);
    expect(mocks.opens[1].params).toMatchObject({ page: 't2', resume: '1' });
  });

  it('URL 欄を空のまま離れると今の URL に戻る', () => {
    const socket = openFirst();
    receive(socket, { type: 'url', url: 'https://a.test/' });
    fireEvent.focus(address());
    fireEvent.change(address(), { target: { value: '' } });
    fireEvent.blur(address());
    expect(address().value).toBe('https://a.test/');
  });

  it('「+」で開いたタブは一覧に現れるまで最初のタブへ戻さず、その前に切れたら resume=1 を付けない', () => {
    const socket = openFirst();
    receive(socket, { type: 'tabs', tabs: [tab('t1')] });
    fireEvent.click(screen.getByRole('button', { name: 'newTab' }));
    expect(mocks.opens).toHaveLength(2);
    const newPageId = mocks.opens[1].params.page;
    expect(newPageId).not.toBe('t1');
    expect(mocks.opens[1].params.resume).toBeUndefined();

    const fresh = deliver();
    onOpen(fresh);
    // 新しいタブがまだ一覧に無い tabs メッセージが来ても、選択は新しいタブのまま。
    receive(fresh, { type: 'tabs', tabs: [tab('t1')] });
    expect(mocks.opens).toHaveLength(2);

    // 一覧に返る前の切断では resume=1 を付けない（閉じたタブ扱いを防ぐ）。
    drop(fresh);
    advance(1000);
    expect(mocks.opens).toHaveLength(3);
    expect(mocks.opens[2].params).toMatchObject({ page: newPageId });
    expect(mocks.opens[2].params.resume).toBeUndefined();

    const retried = deliver();
    onOpen(retried);
    receive(retried, { type: 'tabs', tabs: [tab('t1'), tab(newPageId)] });
    drop(retried);
    advance(2000);
    expect(mocks.opens).toHaveLength(4);
    expect(mocks.opens[3].params).toMatchObject({ page: newPageId, resume: '1' });
  });

  it('つながっていない間は絵を薄くして重ね表示し、操作を送らない。つながったら最初の絵まで続け、絵が届いたら消す', () => {
    render(<BrowserView serverName="srv" groupId="g1" />);
    expect(screen.queryByRole('status')).toBeNull();
    const socket = deliver();
    expect(screen.queryByRole('status')).toBeNull();
    onOpen(socket);
    receive(socket, { type: 'frame', data: '', cssW: 800, cssH: 600 });
    expect(screen.queryByRole('status')).toBeNull();

    drop(socket);
    expect(screen.getByRole('status')).toHaveTextContent('connection.reconnecting');
    expect(canvas().className).toContain('browser-canvas-stale');
    fireEvent.mouseDown(canvas(), { clientX: 10, clientY: 20, button: 0, buttons: 1 });
    fireEvent.keyDown(screen.getByLabelText('keyboardInputAriaLabel'), { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.change(address(), { target: { value: 'https://example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'toolbar.go' }));
    expect(socket.sent.filter((m) => m.type !== 'resize')).toEqual([]);

    advance(1000);
    const reconnected = deliver();
    onOpen(reconnected);
    // 試している間の connecting で消したり出したりしない。つながったあとも最初の絵までは薄いまま。
    expect(screen.getByRole('status')).toHaveTextContent('connection.reconnecting');
    expect(canvas().className).toContain('browser-canvas-stale');
    expect(screen.getByTitle('connection.connected')).toBeInTheDocument();
    fireEvent.mouseDown(canvas(), { clientX: 10, clientY: 20, button: 0, buttons: 1 });
    expect(reconnected.sent.some((m) => m.type === 'mouse')).toBe(true);

    receive(reconnected, { type: 'frame', data: '', cssW: 800, cssH: 600 });
    expect(screen.queryByRole('status')).toBeNull();
    expect(canvas().className).not.toContain('browser-canvas-stale');
  });

  it('StrictMode でも接続と予定が二重に残らない', () => {
    render(<StrictMode><BrowserView serverName="srv" groupId="g1" /></StrictMode>);
    expect(mocks.opens).toHaveLength(2);
    expect(mocks.opens[0].canceled).toBe(true);
    expect(mocks.opens[1].canceled).toBe(false);

    const socket = deliver(mocks.opens[1]);
    onOpen(socket);
    drop(socket);
    advance(1000);
    expect(mocks.opens).toHaveLength(3);
    advance(60000);
    expect(mocks.opens).toHaveLength(3);
  });
});
