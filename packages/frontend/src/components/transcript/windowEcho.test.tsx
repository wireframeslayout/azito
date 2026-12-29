// @vitest-environment jsdom
// A message accepted by a terminal window's pane, shown until the record has it (and never twice).
import { StrictMode, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import ConversationView from './ConversationView';
import { loadDraft } from './transcriptDrafts';
import type { TranscriptEntry } from './transcriptTypes';
import { useWindowEchoes } from './useWindowEchoes';

vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

const entry = (type: TranscriptEntry['type'], text: string, uuid = `${type}-${text}`): TranscriptEntry => ({
  uuid,
  type,
  timestamp: new Date().toISOString(),
  blocks: [{ kind: 'text', text }],
});

const page = (entries: TranscriptEntry[], nextOffset: number, hasOlder = false) =>
  ({ entries, nextOffset, truncated: false, startOffset: 50, hasOlder });

type Answer = { status: number; body: unknown };

let record: TranscriptEntry[];
let hasOlder: boolean;
let olderPage: { entries: TranscriptEntry[]; prevOffset: number; hasOlder: boolean } | null;
let inputAnswer: (body: unknown) => Promise<Answer>;
let inputCalls: unknown[];
let transcriptUrls: string[];
let intersect: (() => void) | null;

beforeAll(async () => { await i18n.changeLanguage('ja'); });

beforeEach(() => {
  vi.useFakeTimers();
  record = [entry('assistant', 'ready')];
  hasOlder = false;
  olderPage = null;
  inputCalls = [];
  transcriptUrls = [];
  intersect = null;
  inputAnswer = async () => ({ status: 200, body: { ok: true } });
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    if (url.includes('/api/input-candidates')) return new Response(JSON.stringify({ candidates: [], state: 'ready' }), { status: 200 });
    if (url.includes('/api/transcripts/window-input')) {
      const body = JSON.parse(String(options?.body));
      inputCalls.push(body);
      const { status, body: answer } = await inputAnswer(body);
      return new Response(JSON.stringify(answer), { status });
    }
    if (url.includes('/subagents/')) {
      return new Response(JSON.stringify(page([], 0)), { status: 200 });
    }
    if (url.includes('/api/transcripts/claude/')) {
      transcriptUrls.push(url);
      if (url.includes('before=')) {
        return new Response(JSON.stringify(olderPage ?? { entries: [], prevOffset: 0, hasOlder: false }), { status: 200 });
      }
      if (url.includes('offset=')) {
        const from = Number(/offset=(\d+)/.exec(url)![1]);
        return new Response(JSON.stringify(page(record.slice(from), record.length, hasOlder)), { status: 200 });
      }
      return new Response(JSON.stringify(page([...record], record.length, hasOlder)), { status: 200 });
    }
    return new Response(JSON.stringify({ error: `unexpected ${url}` }), { status: 404 });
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
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const box = () => screen.getByRole('combobox') as HTMLTextAreaElement;
const userBubbles = (text: string) => screen.queryAllByText(text)
  .filter((node) => node.closest('.thread-group.is-user') !== null).length;
const show = async (more: Partial<React.ComponentProps<typeof ConversationView>> = {}) => {
  const view = render(
    <StrictMode>
      <ConversationView windowId={5} serverName="srv" sessionId="s1" agentType="claude" paneId="%1" agentDetected {...more} />
    </StrictMode>,
  );
  await pass(50);
  return view;
};
const send = async (text: string) => {
  const input = box();
  fireEvent.change(input, { target: { value: text } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
};

it('shows an accepted message once, then lets the recorded one replace it, also with StrictMode', async () => {
  await show();
  const readsBefore = transcriptUrls.length;
  await send('こんにちは');
  expect(box().value).toBe('');
  expect(screen.getByText('送信中')).toBeInTheDocument();
  expect(userBubbles('こんにちは')).toBe(1);
  // One read at once, not at the next turn of the clock.
  expect(transcriptUrls.length).toBe(readsBefore + 1);

  record = [...record, entry('user', 'こんにちは', 'u1')];
  await pass(2000);
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('こんにちは')).toBe(1);
  expect(document.querySelectorAll('.thread-group.is-user')).toHaveLength(1);
});

it('shows no duplicate when the record has the message before the acceptance answer arrives', async () => {
  let answer: (value: Answer) => void = () => {};
  inputAnswer = () => new Promise<Answer>((resolve) => { answer = resolve; });
  await show();
  const input = box();
  fireEvent.change(input, { target: { value: '先に記録に出る文' } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  expect(input.value).toBe('先に記録に出る文');

  record = [...record, entry('user', '先に記録に出る文', 'u1')];
  await pass(2000);
  expect(userBubbles('先に記録に出る文')).toBe(1);
  expect(screen.queryByText('送信中')).toBeNull();

  await act(async () => { answer({ status: 200, body: { ok: true } }); });
  await pass(10);
  expect(input.value).toBe('');
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('先に記録に出る文')).toBe(1);
});

it('keeps the exact local echo to recorded UUID media alias after the echo bubble is removed', () => {
  const readNow = vi.fn(async () => true);
  const path = '/home/u/.azito/attachments/g2-w5/1700000000000_0123abcd_shot.png';
  const recorded: TranscriptEntry = {
    uuid: 'recorded-uuid', type: 'user', timestamp: null,
    blocks: [{ kind: 'media', mediaId: 'att:g2-w5/1700000000000_0123abcd_shot.png', name: 'shot.png', mediaType: 'image/png', size: 1, state: 'ready' }],
  };
  const { result, rerender } = renderHook(
    ({ entries }: { entries: TranscriptEntry[] }) => useWindowEchoes({ entries, prepended: 0, conversationKey: 'w5:claude:s1:parent', readNow }),
    { initialProps: { entries: [] as TranscriptEntry[] } },
  );
  act(() => { result.current.onAccepted(path, 0, false); });
  const localId = result.current.provisional[0].key;
  rerender({ entries: [recorded] });
  expect(result.current.provisional).toEqual([]);
  expect(result.current.mediaMatches.get(localId)).toBe('recorded-uuid');
});

it('never renders an echo the record already has when the acceptance proper arrives (no render with two)', async () => {
  const readNow = vi.fn(async () => true);
  const seen: number[] = [];
  const { result, rerender } = renderHook(
    ({ entries }: { entries: TranscriptEntry[] }) => {
      const echoes = useWindowEchoes({ entries, prepended: 0, conversationKey: 'w5:claude:s1:parent', readNow });
      seen.push(echoes.provisional.length);
      return echoes;
    },
    { initialProps: { entries: [] as TranscriptEntry[] }, wrapper: StrictMode },
  );
  rerender({ entries: [entry('user', 'もう記録にある文', 'u1')] });
  expect(result.current.recordOffset()).toBe(1);
  act(() => { result.current.onAccepted('もう記録にある文', 0, false); });
  expect(result.current.provisional).toEqual([]);
  expect(seen.every((count) => count === 0)).toBe(true);
  expect(readNow).toHaveBeenCalledTimes(1);
});

it('shows no echo in any render when the record and the acceptance land together', () => {
  const readNow = vi.fn(async () => true);
  const seen: number[] = [];
  const { result, rerender } = renderHook(
    ({ entries }: { entries: TranscriptEntry[] }) => {
      const echoes = useWindowEchoes({ entries, prepended: 0, conversationKey: 'w5:claude:s1:parent', readNow });
      seen.push(echoes.provisional.length);
      return echoes;
    },
    { initialProps: { entries: [] as TranscriptEntry[] }, wrapper: StrictMode },
  );
  act(() => {
    result.current.onAccepted('同じ時に届く文', 0, false);
    rerender({ entries: [entry('user', '同じ時に届く文', 'u1')] });
  });
  expect(result.current.provisional).toEqual([]);
  expect(seen.every((count) => count === 0)).toBe(true);
});

it('drops an acceptance whose send started before a reset or before leaving and re-entering the conversation', () => {
  const readNow = vi.fn(async () => true);
  const { result, rerender } = renderHook(
    ({ conversationKey }: { conversationKey: string }) => useWindowEchoes({ entries: [], prepended: 0, conversationKey, readNow }),
    { initialProps: { conversationKey: 'a' }, wrapper: StrictMode },
  );
  const beforeReset = result.current;
  act(() => { result.current.reset(); });
  act(() => { beforeReset.onAccepted('リセット前の送信', 0, false); });
  expect(result.current.provisional).toEqual([]);

  const beforeLeaving = result.current;
  rerender({ conversationKey: 'b' });
  rerender({ conversationKey: 'a' });
  act(() => { beforeLeaving.onAccepted('離れている間の返事', 0, false); });
  expect(result.current.provisional).toEqual([]);

  act(() => { result.current.onAccepted('いまの送信', 0, false); });
  expect(result.current.provisional.map((message) => message.text)).toEqual(['いまの送信']);
});

it('keeps the text and shows the reason when refused, with no provisional bubble', async () => {
  inputAnswer = async () => ({ status: 409, body: { error: 'the pane is a shell' } });
  await show();
  const input = box();
  fireEvent.change(input, { target: { value: '断られる文' } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  await pass(10);
  expect(input.value).toBe('断られる文');
  expect(screen.getByRole('alert')).toHaveTextContent('the pane is a shell');
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('断られる文')).toBe(0);
});

it('keeps the text, says the outcome is unknown, and sends nothing again when the connection drops', async () => {
  inputAnswer = async () => { throw new TypeError('Failed to fetch'); };
  await show();
  const input = box();
  fireEvent.change(input, { target: { value: '届いたか分からない文' } });
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true }); });
  await pass(10);
  expect(input.value).toBe('届いたか分からない文');
  expect(screen.getByRole('alert')).toHaveTextContent('届いたか確認できません。端末を確かめてください');
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('届いたか分からない文')).toBe(0);
  await pass(6000);
  expect(inputCalls).toHaveLength(1);
});

it('drops the sending mark after 30 seconds for a message the record never writes, and the bubble at the next user message', async () => {
  await show();
  await send('/clear');
  expect(screen.getByText('/clear')).toBeInTheDocument();
  expect(screen.getByText('送信中')).toBeInTheDocument();

  await pass(29_999);
  expect(screen.getByText('送信中')).toBeInTheDocument();
  await pass(1);
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('/clear')).toBe(1);

  record = [...record, entry('user', '次の発言', 'u1')];
  await pass(2000);
  expect(userBubbles('/clear')).toBe(0);
  expect(userBubbles('次の発言')).toBe(1);
});

it('drops the sending mark even when the clock is set back while waiting', async () => {
  await show();
  await send('/clear');
  vi.setSystemTime(Date.now() - 5);
  await pass(30_000);
  expect(screen.queryByText('送信中')).toBeNull();
});

it('matches the message at its recorded place even when older entries were loaded in front', async () => {
  hasOlder = true;
  olderPage = { entries: [entry('user', 'もっと前の同じ文', 'old')], prevOffset: 0, hasOlder: false };
  record = [entry('user', '前からある同じ文', 'existing')];
  await show();

  await send('前からある同じ文');
  expect(userBubbles('前からある同じ文')).toBe(2); // the recorded one and the provisional one

  await act(async () => { intersect!(); });
  await pass(10);
  expect(screen.getByText('もっと前の同じ文')).toBeInTheDocument();

  record = [...record, entry('user', '前からある同じ文', 'new')];
  await pass(2000);
  expect(screen.queryByText('送信中')).toBeNull();
  // existing and new are recorded; the provisional one is gone. The older same text in front is shown as loaded.
  expect(userBubbles('前からある同じ文')).toBe(2);
  expect(userBubbles('もっと前の同じ文')).toBe(1);
});

it('drops only the provisional bubble and keeps the draft when the view is unmounted and remounted', async () => {
  const view = await show();
  await send('外れて消える文');
  expect(screen.getByText('送信中')).toBeInTheDocument();
  fireEvent.change(box(), { target: { value: 'つぎの下書き' } });
  await act(async () => { view.unmount(); });

  await show();
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('外れて消える文')).toBe(0);
  expect(box().value).toBe('つぎの下書き');
  expect(loadDraft('window-5')).toBe('つぎの下書き');
});

it('drops only the provisional bubble when the conversation changes, leaving the input text as it was', async () => {
  const view = await show();
  await send('s1の文');
  expect(screen.getByText('送信中')).toBeInTheDocument();
  fireEvent.change(box(), { target: { value: 's1の下書き' } });

  await act(async () => {
    view.rerender(
      <StrictMode>
        <ConversationView windowId={5} serverName="srv" sessionId="s2" agentType="claude" paneId="%1" agentDetected />
      </StrictMode>,
    );
  });
  await pass(50);
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('s1の文')).toBe(0);
  expect(box().value).toBe('s1の下書き');
  await pass(400);
  expect(loadDraft('window-5')).toBe('s1の下書き');
});

it('keeps the provisional bubble and the input text under a subagent view, and takes the record once it is back', async () => {
  const view = await show();
  await send('親の文');
  expect(screen.getByText('送信中')).toBeInTheDocument();
  fireEvent.change(box(), { target: { value: '親の下書き' } });
  const chat = (cover?: ReactNode) => (
    <StrictMode>
      <ConversationView windowId={5} sessionId="s1" agentType="claude" paneId="%1" agentDetected cover={cover} />
    </StrictMode>
  );

  await act(async () => { view.rerender(chat(<p>a subagent</p>)); });
  record = [...record, entry('user', '親の文', 'u1')];
  await pass(2000);
  // Not read while it is covered: the bubble stays as it was.
  expect(screen.getByText('送信中')).toBeInTheDocument();
  expect(box().value).toBe('親の下書き');

  await act(async () => { view.rerender(chat()); });
  await pass(50);
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('親の文')).toBe(1);
  expect(box().value).toBe('親の下書き');
});

it('does not show a provisional bubble when the conversation changes while the send is in flight', async () => {
  let answer: (value: Answer) => void = () => {};
  inputAnswer = () => new Promise<Answer>((resolve) => { answer = resolve; });
  const view = await show();
  fireEvent.change(box(), { target: { value: '送信中に切り替わる文' } });
  await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }); });
  await act(async () => {
    view.rerender(
      <StrictMode>
        <ConversationView windowId={5} serverName="srv" sessionId="s2" agentType="claude" paneId="%1" agentDetected />
      </StrictMode>,
    );
  });
  await pass(50);
  await act(async () => { answer({ status: 200, body: { ok: true } }); });
  await pass(10);
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('送信中に切り替わる文')).toBe(0);
});

it('does not show a provisional bubble when the conversation changes away and back while the send is in flight', async () => {
  let answer: (value: Answer) => void = () => {};
  inputAnswer = () => new Promise<Answer>((resolve) => { answer = resolve; });
  const view = await show();
  fireEvent.change(box(), { target: { value: '離れて戻る間の文' } });
  await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }); });
  await act(async () => {
    view.rerender(
      <StrictMode>
        <ConversationView windowId={5} serverName="srv" sessionId="s2" agentType="claude" paneId="%1" agentDetected />
      </StrictMode>,
    );
  });
  await pass(50);
  await act(async () => {
    view.rerender(
      <StrictMode>
        <ConversationView windowId={5} serverName="srv" sessionId="s1" agentType="claude" paneId="%1" agentDetected />
      </StrictMode>,
    );
  });
  await pass(50);
  await act(async () => { answer({ status: 200, body: { ok: true } }); });
  await pass(10);
  expect(screen.queryByText('送信中')).toBeNull();
  expect(userBubbles('離れて戻る間の文')).toBe(0);
});
