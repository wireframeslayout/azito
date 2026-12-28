import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HostedConversationView as ConversationView } from './testing/draftHosts';
import WindowChatPanel from './WindowChatPanel';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { formatDateSeparator } from './transcriptFormat';

vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { count?: number }) => (options?.count === undefined ? key : `${key} ${options.count}`);
  const i18n = { language: 'ja' };
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n }) };
});
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const entry = (uuid: string, text: string, timestamp = new Date().toISOString()) => ({ uuid, type: 'assistant', timestamp, blocks: [{ kind: 'text', text }] });
const page = (entries: unknown[], more: object = {}) => ({ entries, nextOffset: 100, truncated: false, startOffset: 50, hasOlder: false, ...more });
let answer: (url: string) => unknown;

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  answer = () => page([]);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const result = url.includes('input-candidates') ? { candidates: [], state: 'ready' } : answer(url);
    if (typeof result === 'object' && result !== null && 'status' in result && 'body' in result) {
      const wrapped = result as { status: number; body: unknown };
      return new Response(JSON.stringify(wrapped.body), { status: wrapped.status });
    }
    return new Response(JSON.stringify(result));
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = vi.fn();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = async (node: React.ReactElement) => { const view = render(<HotkeyProvider>{node}</HotkeyProvider>); await pass(50); return view; };
const conversation = (more: object = {}) => <ConversationView windowId={5} serverName="srv" sessionId="s1" agentType="claude" paneId="%1" agentDetected {...more} />;

it('P0668: 読み返し中に届くと「新着 N 件」を出し、押すと最新へ飛ぶ', async () => {
  answer = (url) => (url.includes('offset=') ? page([]) : page([entry('a', 'first')]));
  await show(conversation());
  const log = screen.getByRole('region', { name: 'conversation.logLabel' });
  Object.defineProperties(log, { scrollHeight: { value: 1000 }, clientHeight: { value: 100 }, scrollTop: { writable: true, value: 900 } });
  fireEvent.scroll(log);
  log.scrollTop = 100;
  fireEvent.scroll(log);
  answer = () => page([entry('b', 'second'), entry('c', 'third')], { nextOffset: 200 });
  await pass(2000);
  vi.mocked(Element.prototype.scrollTo).mockClear();
  answer = () => page([]);
  fireEvent.click(screen.getByRole('button', { name: /conversation.jumpToLatestWithCount 2/ }));
  expect(Element.prototype.scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' });
  expect(screen.queryByRole('button', { name: /jumpToLatestWithCount/ })).toBeNull();
});

it('P0671: 日付が変わる所に日付の区切りを出す', async () => {
  const days = ['2026-08-08T12:00:00', '2026-08-09T12:00:00'];
  answer = () => page([entry('a', 'one', days[0]), { ...entry('u', 'ask', days[0]), type: 'user' }, entry('b', 'two', days[1])]);
  await show(conversation());
  for (const day of days) expect(screen.getAllByText(formatDateSeparator(day, 'ja'))).toHaveLength(1);
});

it('P0717: 質問の内容が取れないときは、待っていることと理由と「端末を開く」を出す', async () => {
  answer = () => page([entry('a', 'first')], { pendingInteraction: true, pendingContentIssue: 'unreadable' });
  const onChangeViewMode = vi.fn();
  await show(conversation({ onChangeViewMode, viewMode: 'chat' }));
  const banner = screen.getByText(/conversation.pendingInteraction.message/);
  expect(banner).toHaveTextContent('conversation.pendingInteraction.issue.unreadable');
  fireEvent.click(banner.parentElement!.querySelector('button')!);
  expect(onChangeViewMode).toHaveBeenCalledWith('terminal');
});

const panel = () => <WindowChatPanel windowId={5} serverName="srv" onOpenTerminal={onOpenTerminal} />;
const onOpenTerminal = vi.fn();

it('P0663: 会話がまだ無くても入力欄を出し、送ったら自動で会話に切り替わる', async () => {
  let started = false;
  answer = (url) => {
    if (url.includes('resolve-window')) return started ? { resolved: true, sessionId: 's1', agentType: 'codex', paneId: '%1', agentDetected: true } : { resolved: false, reason: 'no_recent_session', paneId: '%1', agentDetected: true };
    if (url.includes('window-input')) return { ok: true };
    return page([entry('a', 'the first answer')]);
  };
  await show(panel());
  expect(screen.getByText('windowChat.empty.title')).toBeInTheDocument();
  const input = screen.getByRole('combobox');
  fireEvent.change(input, { target: { value: 'hello' } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  started = true;
  await pass(3000);
  await pass(50);
  expect(screen.getByText('the first answer')).toBeInTheDocument();
});

it('P0689: 断られたときは文を入力欄に残し、理由を出す（端末のウィンドウの画面で）', async () => {
  answer = (url) => {
    if (url.includes('resolve-window')) return { resolved: true, sessionId: 's1', agentType: 'codex', paneId: '%1', agentDetected: true };
    if (url.includes('window-input')) return { status: 409, body: { error: 'the pane is a shell' } };
    return page([entry('a', 'user', 'first')]);
  };
  await show(panel());
  await pass(50);
  const input = screen.getByRole('combobox') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: 'hello' } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  await pass(10);
  expect(screen.getByRole('alert')).toHaveTextContent('the pane is a shell');
  expect(input.value).toBe('hello');
});

it('P0664: 会話を見つけられないときは理由を出し、場所が分からなければ「再試行」「端末で開く」を出す', async () => {
  let asked = 0;
  answer = () => { asked += 1; return { resolved: false, reason: 'no_recent_session' }; };
  await show(panel());
  expect(screen.getByText('windowChat.notFound.no_recent_session')).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'windowChat.openTerminal' }));
  expect(onOpenTerminal).toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'windowChat.retry' })); });
  expect(asked).toBe(2);
});

it.each(['agent_unreachable', 'agent_outdated'])('P0665: %s でも入力欄から送れる', async (reason) => {
  const sent: string[] = [];
  answer = (url) => { if (url.includes('window-input')) { sent.push(url); return { ok: true }; } return { resolved: false, reason, paneId: '%1', agentDetected: true }; };
  await show(panel());
  expect(screen.getByText(`windowChat.notFound.${reason}`)).toBeInTheDocument();
  const input = screen.getByRole('combobox');
  fireEvent.change(input, { target: { value: 'hello' } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  expect(sent).toHaveLength(1);
});
