import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BrowserView from './BrowserView';

const mocks = vi.hoisted(() => ({
  sockets: [] as Array<{ params: Record<string, string>; socket: any }>,
  toast: vi.fn(),
}));
vi.mock('../api/wsUrl', () => ({
  openSocket: (params: Record<string, string>, { onSocket }: { onSocket: (s: unknown) => void }) => {
    const socket = { readyState: 1, sent: [] as any[], send(data: string) { this.sent.push(JSON.parse(data)); }, close: vi.fn() };
    mocks.sockets.push({ params, socket });
    onSocket(socket);
    return () => {};
  },
}));
vi.mock('../api/contractClient', () => ({ callApi: vi.fn() }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('react-i18next', () => {
  const t = (key: string, o?: { serverName?: string }) => (o?.serverName ? `${key} ${o.serverName}` : key);
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }), initReactI18next: { type: '3rdParty', init() {} } };
});

let resized: (entries: unknown[]) => void = () => {};
let frames: Array<(now: number) => void> = [];

beforeEach(() => {
  mocks.sockets.length = 0;
  frames = [];
  vi.stubGlobal('ResizeObserver', class { constructor(cb: (e: unknown[]) => void) { resized = cb; } observe() {} disconnect() {} });
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => { frames.push(cb); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  HTMLCanvasElement.prototype.getContext = () => null;
  HTMLElement.prototype.scrollIntoView = () => {};
  HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1024, height: 720, right: 1024, bottom: 720, x: 0, y: 0, toJSON() {} });
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get: () => document.body });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function open() {
  const view = render(<BrowserView serverName="srv" groupId="g1" />);
  act(() => { current().onopen(); });
  return view;
}
const current = () => mocks.sockets[mocks.sockets.length - 1].socket;
const sent = () => current().sent.filter((m: any) => m.type !== 'resize');
const receive = (msg: unknown) => act(() => { current().onmessage({ data: JSON.stringify(msg) }); });
const canvas = () => document.querySelector('canvas') as HTMLCanvasElement;
const keyboard = () => screen.getByLabelText('keyboardInputAriaLabel') as HTMLInputElement;
const address = () => screen.getByLabelText('URL') as HTMLInputElement;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const tab = (tabId: string, over: Record<string, unknown> = {}) => ({ tabId, url: `https://${tabId}.test/p`, title: null, loading: false, ...over });
const touch = (type: 'touchstart' | 'touchmove' | 'touchend', clientY: number, at: number) => {
  const point = { identifier: 1, clientX: 100, clientY };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    touches: { value: type === 'touchend' ? [] : [point] },
    changedTouches: { value: [point] },
    timeStamp: { value: at },
  });
  act(() => { canvas().dispatchEvent(event); });
};

describe('共有ブラウザの操作', () => {
  it('P0563: タブ帯は題名かURLと回転印/地球の印を出し、押すとそのタブへつなぎ直す', () => {
    open();
    receive({ type: 'tabs', tabs: [tab('t1', { title: 'First' }), tab('t2', { loading: true })] });
    const second = screen.getByRole('button', { name: /t2\.test\/p/ });
    expect(screen.getByRole('button', { name: /First/ }).querySelector('svg circle')).not.toBeNull();
    expect(second.querySelector('.browser-tab-spinner')).not.toBeNull();
    fireEvent.click(second);
    expect(mocks.sockets[mocks.sockets.length - 1].params).toMatchObject({ mode: 'browser', server: 'srv', group: 'g1', page: 't2' });
  });

  it('P0564: ＋で openTab を送り、新しいタブへ切り替える', () => {
    open();
    const first = current();
    click('newTab');
    const message = first.sent.find((m: any) => m.type === 'openTab');
    expect(message.tabId).toBeTruthy();
    expect(mocks.sockets[mocks.sockets.length - 1].params.page).toBe(message.tabId);
  });

  it('P0565: ×の押下と Enter・Space で closeTab を送る', () => {
    open();
    receive({ type: 'tabs', tabs: [tab('t1'), tab('t2')] });
    const [, close] = screen.getAllByRole('button', { name: 'closeTabLabel' });
    fireEvent.click(close);
    fireEvent.keyDown(close, { key: 'Enter' });
    fireEvent.keyDown(close, { key: ' ' });
    expect(sent()).toEqual(Array(3).fill({ type: 'closeTab', tabId: 't2' }));
  });

  it('P0566: 接続の状態を点の文言で出す（接続中・接続済み・切断・エラー）', () => {
    render(<BrowserView serverName="srv" groupId="g1" />);
    expect(screen.getByTitle('connection.connecting')).toBeInTheDocument();
    act(() => { current().onopen(); });
    expect(screen.getByTitle('connection.connected')).toBeInTheDocument();
    act(() => { current().onclose(); });
    expect(screen.getByTitle('connection.disconnected')).toBeInTheDocument();
    act(() => { current().onerror(); });
    expect(screen.getByTitle('connection.error')).toBeInTheDocument();
  });

  it('P0567 P0568 P0569: 戻る・進む・読み直すを送る', () => {
    open();
    click('toolbar.back');
    click('toolbar.forward');
    click('toolbar.reload');
    expect(sent()).toEqual([{ type: 'back' }, { type: 'forward' }, { type: 'reload' }]);
  });

  it('P0570 P0573: 読み込み中は停止ボタンと輪と進み具合の帯になり、押すと中止を送る', () => {
    open();
    receive({ type: 'loading', loading: true });
    expect(document.querySelector('.browser-reload-ring')).not.toBeNull();
    expect(document.querySelector('.browser-progress-track.is-loading')).not.toBeNull();
    click('toolbar.stop');
    expect(sent()).toEqual([{ type: 'stopLoading' }]);
    receive({ type: 'loading', loading: false });
    expect(document.querySelector('.browser-progress-track.is-loading')).toBeNull();
  });

  it('P0571: Enter と Go で URL を開き、URL でなければ Google 検索にする', () => {
    open();
    fireEvent.change(address(), { target: { value: 'localhost:5173' } });
    fireEvent.keyDown(address(), { key: 'Enter' });
    fireEvent.change(address(), { target: { value: 'two words' } });
    click('toolbar.go');
    expect(sent()).toEqual([
      { type: 'navigate', url: 'http://localhost:5173' },
      { type: 'navigate', url: 'https://www.google.com/search?q=two%20words' },
    ]);
  });

  it('P0572: アドレス欄は今のページの URL に追従し、入力し始めたら上書きしない', () => {
    open();
    receive({ type: 'url', url: 'https://a.test/' });
    expect(address().value).toBe('https://a.test/');
    fireEvent.focus(address());
    fireEvent.change(address(), { target: { value: 'typing' } });
    receive({ type: 'url', url: 'https://b.test/' });
    expect(address().value).toBe('typing');
  });

  it('P0574: 時計の印で履歴を出し、選ぶと開き直し、外側クリックと Esc で閉じる', () => {
    open();
    receive({ type: 'url', url: 'https://a.test/' });
    receive({ type: 'url', url: 'https://b.test/' });
    click('toolbar.history');
    fireEvent.click(screen.getByRole('menuitem', { name: 'https://a.test/' }));
    expect(sent()).toEqual([{ type: 'navigate', url: 'https://a.test/' }]);
    expect(screen.queryByRole('menu')).toBeNull();
    click('toolbar.history');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    click('toolbar.history');
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('P0576: 映像の上の押下・移動・離しをページ座標で送る', () => {
    open();
    receive({ type: 'frame', data: '', cssW: 2048, cssH: 1440 });
    fireEvent.mouseDown(canvas(), { clientX: 10, clientY: 20, button: 0, buttons: 1 });
    fireEvent.mouseMove(canvas(), { clientX: 30, clientY: 40, buttons: 1 });
    fireEvent.mouseUp(canvas(), { clientX: 30, clientY: 40, button: 0 });
    expect(sent()).toEqual([
      { type: 'mouse', kind: 'mousePressed', x: 20, y: 40, button: 'left' },
      { type: 'mouse', kind: 'mouseMoved', x: 60, y: 80, button: 'left' },
      { type: 'mouse', kind: 'mouseReleased', x: 60, y: 80, button: 'left' },
    ]);
  });

  it('P0577: サーバーの指定でマウスの形が変わる', () => {
    open();
    receive({ type: 'cursor', cursor: 'pointer' });
    expect(canvas().style.cursor).toBe('pointer');
  });

  it('P0578: ホイールを送る', () => {
    open();
    fireEvent.wheel(canvas(), { clientX: 5, clientY: 6, deltaX: 1, deltaY: 120 });
    expect(sent()).toEqual([{ type: 'mouse', kind: 'mouseWheel', x: 5, y: 6, deltaX: 1, deltaY: 120 }]);
  });

  it('P0579: 右クリックは手元のメニューを出さず、ページへ右ボタンとして送る', () => {
    open();
    expect(fireEvent.contextMenu(canvas())).toBe(false);
    fireEvent.mouseDown(canvas(), { button: 2, buttons: 2 });
    expect(sent()).toEqual([expect.objectContaining({ kind: 'mousePressed', button: 'right' })]);
  });

  it('P0580: スワイプでスクロールし、離すと慣性で流れ続ける', () => {
    open();
    touch('touchstart', 400, 0);
    touch('touchmove', 340, 16);
    touch('touchmove', 280, 32);
    act(() => { frames.splice(0).forEach((f) => f(32)); });
    expect(sent()).toEqual([expect.objectContaining({ kind: 'mouseWheel', deltaY: 120 })]);
    touch('touchend', 280, 33);
    act(() => { frames.splice(0).forEach((f) => f(50)); });
    act(() => { frames.splice(0).forEach((f) => f(66)); });
    expect(sent().length).toBeGreaterThan(1);
    expect(sent().at(-1).deltaY).toBeGreaterThan(0);
  });

  it('P0581: タップはクリックになり、入力欄でなければキーボードを閉じる', () => {
    open();
    touch('touchstart', 100, 0);
    touch('touchend', 100, 10);
    expect(sent().map((m: any) => m.kind ?? m.type)).toEqual(['mousePressed', 'mouseReleased', 'queryEditable']);
    expect(document.activeElement).toBe(keyboard());
    receive({ type: 'editable', editable: false, requestId: sent()[2].requestId });
    expect(document.activeElement).not.toBe(keyboard());
  });

  it('P0582: キーと変換中の文字と確定文字をページへ送る', () => {
    open();
    fireEvent.keyDown(keyboard(), { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.compositionStart(keyboard());
    fireEvent.compositionUpdate(keyboard(), { data: 'に' });
    fireEvent.compositionEnd(keyboard(), { data: '日' });
    expect(sent()).toEqual([
      { type: 'key', kind: 'keyDown', key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
      { type: 'composition', text: '', selectionStart: 0, selectionEnd: 0 },
      { type: 'composition', text: 'に', selectionStart: 1, selectionEnd: 1 },
      { type: 'insertText', text: '日' },
    ]);
  });

  it('P0583: Ctrl+C でページの選択を手元のクリップボードへ写す', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    open();
    fireEvent.keyDown(keyboard(), { key: 'c', ctrlKey: true });
    expect(sent()).toEqual([{ type: 'copySelection' }]);
    receive({ type: 'clipboard', text: '選択' });
    expect(writeText).toHaveBeenCalledWith('選択');
  });

  it('P0584: 貼り付けた文字をページへ送る', () => {
    open();
    fireEvent.paste(keyboard(), { clipboardData: { getData: () => 'pasted' } });
    expect(sent()).toEqual([{ type: 'insertText', text: 'pasted' }]);
  });

  it('P0585: 表示欄の大きさが変わると遠隔の表示幅・高さを送る', () => {
    vi.useFakeTimers();
    open();
    current().sent.length = 0;
    act(() => { resized([{ contentRect: { width: 800.4, height: 600 } }]); vi.advanceTimersByTime(300); });
    expect(current().sent).toEqual([{ type: 'resize', width: 800, height: 600 }]);
  });

  it('P0586: 同じタブの他の人のカーソルを出し、抜けたら消す', () => {
    open();
    const markers = () => document.querySelectorAll('path[d^="M1 1L1"]');
    receive({ type: 'peerCursor', id: 1, x: 10, y: 10 });
    expect(markers()).toHaveLength(1);
    expect(markers()[0].getAttribute('fill')).toBe('var(--success)');
    receive({ type: 'peerLeft', id: 1 });
    expect(markers()).toHaveLength(0);
  });

  it('P0587: ページがファイルを求めると選択を開き、選んだ中身を送る', async () => {
    open();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const picker = vi.spyOn(input, 'click').mockImplementation(() => {});
    receive({ type: 'filechooser', multiple: true });
    expect(picker).toHaveBeenCalled();
    expect(input.multiple).toBe(true);
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['hi'], 'a.txt', { type: 'text/plain' })] });
    fireEvent.change(input);
    await vi.waitFor(() => expect(sent()).toEqual([{ type: 'filechooser-response', files: [{ name: 'a.txt', mimeType: 'text/plain', base64: 'aGk=' }] }]));
  });

  it('P0588: 接続のエラー理由を画面に出す', () => {
    open();
    receive({ type: 'error', message: 'chromium is missing' });
    expect(screen.getByText('chromium is missing').style.color).toBe('var(--danger)');
  });

  it('P0589 P0591: 空のタブはサーバー名と説明と使い方4つの開始ページになる', () => {
    open();
    receive({ type: 'url', url: 'about:blank' });
    expect(screen.getByText('startPage.title srv')).toBeInTheDocument();
    expect(screen.getByText('startPage.description')).toBeInTheDocument();
    for (const tip of ['localhost', 'devtools', 'cursor', 'touch']) {
      expect(screen.getByText(`startPage.tips.${tip}.title`)).toBeInTheDocument();
      expect(screen.getByText(`startPage.tips.${tip}.description`)).toBeInTheDocument();
    }
  });

  it('P0590: 開始ページの近道を押すと開く', () => {
    open();
    for (const [label, url] of [['localhost:5173', 'http://localhost:5173'], ['localhost:3001', 'http://localhost:3001'], ['example.com', 'https://example.com']]) {
      receive({ type: 'url', url: 'about:blank' });
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(sent().at(-1)).toEqual({ type: 'navigate', url });
    }
  });
});
