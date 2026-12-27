// @vitest-environment jsdom
// The window chat as it behaves from outside (requests and what is shown), so that splitting its display from its requests keeps it.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../../i18n';
import ConversationView from './ConversationView';
import { resetWindowOutboxes } from './windowOutbox';

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const entry = (uuid: string, type: 'user' | 'assistant', text: string) =>
  ({ uuid, type, timestamp: new Date().toISOString(), blocks: [{ kind: 'text', text }] });
const page = (entries: unknown[], more: Record<string, unknown> = {}) =>
  ({ entries, nextOffset: 100, truncated: false, startOffset: 50, hasOlder: false, ...more });

let requests: { url: string; body: unknown }[];
let answer: (url: string) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>;
let intersect: (() => void) | null;

beforeEach(() => {
  resetWindowOutboxes();
  vi.useFakeTimers();
  requests = [];
  intersect = null;
  answer = () => ({ body: page([]) });
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    requests.push({ url, body: typeof options?.body === 'string' ? JSON.parse(options.body) : undefined });
    const { status = 200, body } = await (url.includes('chat-commands') ? { body: { commands: [] } } : answer(url));
    return new Response(JSON.stringify(body), { status });
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { intersect = () => callback([{ isIntersecting: true }]); }
    observe() {}
    disconnect() {}
  });
  Element.prototype.scrollTo = () => {};
});
afterEach(() => {
  resetWindowOutboxes();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = async () => {
  const view = render(<ConversationView windowId={5} sessionId="s1" agentType="claude" paneId="%1" agentDetected />);
  await pass(50);
  return view;
};
const transcriptUrls = () => requests.map((r) => r.url).filter((u) => u.includes('/api/transcripts/claude/'));

it('loads the end of the conversation, then follows it from there', async () => {
  answer = (url) => ({ body: url.includes('offset=') ? page([entry('b', 'assistant', 'second')], { nextOffset: 200 }) : page([entry('a', 'user', 'first')]) });
  await show();
  expect(screen.getByText('first')).toBeInTheDocument();
  expect(transcriptUrls()).toEqual(['/api/transcripts/claude/s1?windowId=5&']);
  await pass(2000);
  expect(transcriptUrls()[1]).toBe('/api/transcripts/claude/s1?windowId=5&offset=100');
  expect(screen.getByText('second')).toBeInTheDocument();
});

it('reads older entries when the top comes into view', async () => {
  answer = (url) => ({
    body: url.includes('before=') ? { entries: [entry('o', 'user', 'older')], prevOffset: 0, hasOlder: false }
      : url.includes('offset=') ? page([]) : page([entry('a', 'user', 'first')], { hasOlder: true }),
  });
  await show();
  await act(async () => { intersect!(); });
  await pass(10);
  expect(transcriptUrls()).toContain('/api/transcripts/claude/s1?windowId=5&before=50');
  expect(screen.getByText('older')).toBeInTheDocument();
});

it('offers a retry after a failed load, and says when the conversation is gone', async () => {
  let fail = true;
  answer = () => (fail ? { status: 500, body: { error: 'boom' } } : { status: 404, body: { error: 'no' } });
  await show();
  expect(screen.getByText('boom')).toBeInTheDocument();
  fail = false;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /再試行|Retry/ })); });
  await pass(10);
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('sends to the pane, keeps the text with the reason when refused, and clears it when taken', async () => {
  let refuse = true;
  answer = (url) => (url.includes('window-input')
    ? refuse ? { status: 409, body: { error: 'the pane is a shell' } } : { body: { ok: true } }
    : { body: page([entry('a', 'user', 'first')]) });
  await show();
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: 'hello' } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  expect(screen.getByRole('alert')).toHaveTextContent('the pane is a shell');
  expect(input.value).toBe('hello');
  refuse = false;
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  expect(input.value).toBe('');
  expect(requests.filter((r) => r.url.endsWith('window-input')).at(-1)!.body).toEqual({ windowId: 5, paneId: '%1', text: 'hello' });
});

it('shows the sent text at once as sending, clears the input, and puts it back when refused while keeping later typing', async () => {
  let release: ((value: { status: number; body: unknown }) => void) | null = null;
  answer = (url) => (url.includes('window-input')
    ? new Promise((resolve) => { release = resolve; })
    : { body: page([entry('a', 'user', 'first')]) });
  await show();
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: 'hello' } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  expect(input.value).toBe('');
  expect(screen.getByText(/送信中|Sending/)).toBeInTheDocument();
  expect(screen.getByText('hello')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'typed meanwhile' } });
  await act(async () => {
    release!({ status: 409, body: { error: 'the pane is a shell' } });
    await Promise.resolve();
  });
  await pass(10);
  expect(screen.queryByText('hello')).toBeNull();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello\n\ntyped meanwhile');
  expect(screen.getByRole('alert')).toHaveTextContent('the pane is a shell');
});

it('interrupts the pane from the live status row', async () => {
  answer = (url) => ({ body: url.includes('window-signal') ? { ok: true } : url.includes('offset=') ? page([]) : page([entry('a', 'user', 'first')]) });
  await show();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /停止|Stop/ })); });
  expect(requests.find((r) => r.url.endsWith('window-signal'))!.body).toEqual({ windowId: 5, paneId: '%1', action: 'interrupt' });
});
