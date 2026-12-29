// @vitest-environment jsdom
// Messages between conversations as they show in a window's chat, with the hub answering as agreed with the list API.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../../../i18n';
import i18n from '../../../i18n';
import ConversationView from '../../transcript/ConversationView';
import type { InlineMessage } from './placeMessages';

vi.mock('../../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
const auth = vi.hoisted(() => ({ readOnly: false }));
vi.mock('../../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => auth.readOnly }));

const ID = '11111111-1111-4111-8111-111111111111';
const OUT = '22222222-2222-4222-8222-222222222222';
const NOTICE = `[AZITO] W-52 から連絡が 1 件届いています（id: ${ID}）。message_read で読んでください。利用者の発言ではありません。`;
const now = Date.now();
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const records = [
  { uuid: 'a', type: 'system', systemKind: 'peer_message', timestamp: new Date(now - 60_000).toISOString(), blocks: [{ kind: 'text', text: NOTICE }] },
  { uuid: 'b', type: 'assistant', timestamp: new Date(now - 50_000).toISOString(), blocks: [{ kind: 'text', text: 'ok' }] },
];
const message = (over: Partial<InlineMessage> = {}): InlineMessage => ({
  id: ID, direction: 'in', from: { number: 'W-52', name: 'API の改修' }, to: { number: 'W-5', name: '画面' },
  threadId: ID, replyTo: null, text: '型を直しました', state: 'read', reason: null, createdAt: stamp(now - 60_000), notifiedAt: null, readAt: null, ...over,
});
const outgoing = (over: Partial<InlineMessage> = {}) =>
  message({ id: OUT, direction: 'out', to: { number: 'W-52', name: 'API の改修' }, text: '確認してください', state: 'pending', reason: 'no_wake_path', createdAt: stamp(now - 40_000), ...over });

let urls: string[];
let messages: (url: string) => { status?: number; body: unknown };
const asked = () => urls.filter((url) => url.startsWith('/api/messages'));

beforeEach(async () => {
  vi.useFakeTimers({ now });
  await i18n.changeLanguage('ja');
  auth.readOnly = false;
  urls = [];
  messages = () => ({ body: [outgoing(), message()] });
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    const { status = 200, body } = url.startsWith('/api/messages') ? messages(url)
      : url.includes('input-candidates') ? { body: { candidates: [], state: 'ready' } }
        : { body: { entries: url.includes('offset=') ? [] : records, nextOffset: 100, truncated: false, startOffset: 0, hasOlder: false } };
    return new Response(JSON.stringify(body), { status });
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollTo = () => {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = async () => {
  render(<ConversationView windowId={5} serverName="srv" sessionId="s1" agentType="claude" paneId="%1" agentDetected />);
  await pass(50);
};
const rowOf = (text: string) => screen.getByText(text).closest('details')!;

it('shows the received message open and the sent one folded with what became of it', async () => {
  await show();
  expect(screen.getByText('型を直しました')).toBeVisible();
  expect(screen.getByText('型を直しました').closest('details')).toHaveTextContent('API の改修 からの連絡');
  const row = rowOf('確認してください');
  expect(row).not.toHaveAttribute('open');
  expect(row.querySelector('summary')).toHaveTextContent('API の改修 へ連絡しました');
  expect(row.querySelector('summary')).toHaveTextContent('待っています');
  expect(row.querySelector('summary')).toHaveTextContent('相手は、自動では受け取れません');
  expect(row.querySelector('summary')).toHaveTextContent('相手の会話で「連絡を読んで」と頼んでください');
  expect(document.body).not.toHaveTextContent('連絡が 1 件届いています');
  expect(document.body).not.toHaveTextContent(ID);
  expect(asked()).toEqual(['/api/messages?number=W-5']);
});

it.each([['pending', '待っています'], ['notified', '届きました'], ['read', '読みました'], ['failed', '送れませんでした']] as const)('says %s in words and by the shape of its dot', async (state, words) => {
  messages = () => ({ body: [outgoing({ state, reason: null }), message()] });
  await show();
  expect(screen.getByText(words)).toHaveClass(`is-${state}`);
});

it('reads again every 30 s while a sent message is on its way, and stops once it is read', async () => {
  await show();
  messages = () => ({ body: [outgoing({ state: 'read', reason: null }), message()] });
  await pass(30_000);
  expect(asked()).toHaveLength(2);
  expect(screen.getAllByText('読みました')).toHaveLength(1);
  await pass(60_000);
  expect(asked()).toHaveLength(2);
});

it('folds a body past 800 characters until it is asked for', async () => {
  messages = () => ({ body: [message({ text: 'x'.repeat(801) })] });
  await show();
  expect(screen.getByText(`${'x'.repeat(800)}…`)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '続きを表示' }));
  expect(screen.getByText('x'.repeat(801))).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'たたむ' })).toHaveAttribute('aria-expanded', 'true');
});

it('does not fold a body of 800 characters', async () => {
  messages = () => ({ body: [message({ text: 'x'.repeat(800) })] });
  await show();
  expect(screen.queryByRole('button', { name: '続きを表示' })).toBeNull();
});

it('asks by ID for a notice the list does not hold, once', async () => {
  messages = (url) => ({ body: url.includes('ids=') ? [message()] : [] });
  await show();
  expect(asked()).toEqual(['/api/messages?number=W-5', `/api/messages?number=W-5&ids=${ID}`]);
  expect(screen.getByText('型を直しました')).toBeVisible();
});

it('says the message could not be read when the hub does not have it', async () => {
  messages = () => ({ body: [] });
  await show();
  expect(screen.getByText('本文を読み込めませんでした')).toBeVisible();
  expect(screen.getByText('本文を読み込めませんでした').closest('details')).toHaveTextContent('W-52 からの連絡');
});

it('says it is loading until the hub answers, and tries again after a failure', async () => {
  let answer: (() => void) | undefined;
  const passThrough = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url === '/api/messages?number=W-5' && !answer) await new Promise<void>((resolve) => { answer = resolve; });
    return passThrough(url, options);
  }));
  messages = () => ({ status: 500, body: { error: 'x' } });
  await show();
  expect(screen.getByText('読み込んでいます')).toBeVisible();
  await act(async () => { answer!(); });
  await pass(50);
  expect(screen.getByText('本文を読み込めませんでした')).toBeVisible();
});

it('asks nothing of the messages API from a read device', async () => {
  auth.readOnly = true;
  await show();
  await pass(60_000);
  expect(asked()).toEqual([]);
  expect(screen.getByText('本文を読み込めませんでした')).toBeVisible();
});
