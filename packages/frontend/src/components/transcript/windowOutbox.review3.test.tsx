// @vitest-environment jsdom
// The third review's table: where a sent message is while it is not yet known to have arrived.
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import i18n from '../../i18n';
import ConversationView from './ConversationView';
import WindowChatPanel from './WindowChatPanel';
import { resetWindowOutboxes } from './windowOutbox';

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

interface Sent { url: string; body: unknown; signal?: AbortSignal }
let requests: Sent[];
let transcriptAnswer: (url: string) => unknown;
let resolveAnswer: (url: string) => unknown;
let inputHandler: (body: unknown) => Response | Promise<Response>;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const page = (entries: unknown[], more: Record<string, unknown> = {}) =>
  ({ entries, nextOffset: 200, truncated: false, startOffset: 50, hasOlder: false, ...more });
const userEntry = (uuid: string, text: string, timestamp = new Date().toISOString()) =>
  ({ uuid, type: 'user', timestamp, blocks: [{ kind: 'text', text }] });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** Waits longer than the default: the full suite runs many files at once on a shared machine. */
const eventually: typeof waitFor = (callback, options) => waitFor(callback, { timeout: 5000, ...options });
const send = (input: HTMLElement, text: string) => {
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
};
const inputCalls = () => requests.filter((r) => r.url.endsWith('/window-input'));
const paneOnly = { resolved: false, reason: 'no_recent_session', paneId: '%1', agentDetected: true };
const resolvedClaude = { resolved: true, sessionId: 's1', agentType: 'claude', paneId: '%1', agentDetected: true };
const resolved = (sessionId: string, paneId = '%1') =>
  ({ resolved: true, sessionId, agentType: 'claude', paneId, agentDetected: true });
const alerts = () => screen.queryAllByRole('alert').map((el) => el.textContent ?? '');
const hasAlert = (text: string) => alerts().some((alert) => alert.includes(text));

beforeEach(async () => {
  localStorage.clear();
  resetWindowOutboxes();
  await i18n.changeLanguage('ja');
  requests = [];
  transcriptAnswer = () => page([]);
  resolveAnswer = () => paneOnly;
  inputHandler = () => json(200, { ok: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined;
    requests.push({ url, body, signal: options?.signal ?? undefined });
    if (url.endsWith('/window-input')) return inputHandler(body);
    if (url.includes('chat-commands')) return json(200, { commands: [] });
    if (url.includes('resolve-window')) return json(200, resolveAnswer(url));
    if (url.includes('/api/transcripts/')) return json(200, transcriptAnswer(url));
    return json(200, {});
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = vi.fn();
});

afterEach(() => {
  cleanup();
  resetWindowOutboxes();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const conversation = (sessionId: string) =>
  <ConversationView windowId={5} sessionId={sessionId} agentType="claude" paneId="%1" agentDetected />;

describe('the third review: a message stays where it can be seen until its outcome is known', () => {
  it('1. refuses into the visible input of a window opened twice, and the hidden side takes nothing', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    resolveAnswer = () => paneOnly;
    render(
      <StrictMode>
        <WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible={false} />
        <WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible />
      </StrictMode>,
    );
    await eventually(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
    const [hiddenInput, visibleInput] = screen.getAllByRole('textbox') as HTMLTextAreaElement[];
    send(visibleInput, 'hello');
    await eventually(() => expect(inputCalls()).toHaveLength(1));
    await act(async () => { answer.resolve(json(409, { error: 'the pane is busy' })); await Promise.resolve(); });
    await eventually(() => expect(visibleInput.value).toBe('hello'));
    expect(alerts()).toEqual(['the pane is busy']);
    expect(hiddenInput.value).toBe('');
  });

  it('2. puts the refused text back into the sending side when both inputs are visible', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    resolveAnswer = () => paneOnly;
    render(
      <>
        <WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible />
        <WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible />
      </>,
    );
    await eventually(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
    const [, second] = screen.getAllByRole('textbox') as HTMLTextAreaElement[];
    send(second, 'hello');
    await eventually(() => expect(inputCalls()).toHaveLength(1));
    await act(async () => { answer.resolve(json(409, { error: 'the pane is busy' })); await Promise.resolve(); });
    await eventually(() => expect(second.value).toBe('hello'));
    expect(hasAlert('the pane is busy')).toBe(true);
  });

  it('3. keeps the refused text in the outbox while no input is visible and gives it to the next visible one', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    resolveAnswer = () => paneOnly;
    const view = render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible />);
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    await eventually(() => expect(inputCalls()).toHaveLength(1));
    view.rerender(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible={false} />);
    await act(async () => { answer.resolve(json(409, { error: 'the pane is busy' })); await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
    expect(input.value).toBe('');
    expect(alerts()).toEqual([]);

    view.rerender(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible />);
    await eventually(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello'));
    expect(hasAlert('the pane is busy')).toBe(true);
  });

  it('4. keeps using the remaining reader before and after sending when the later-opened panel is closed', async () => {
    resolveAnswer = () => resolvedClaude;
    transcriptAnswer = () => page([], { startOffset: 0, nextOffset: 0 });
    const Two = ({ second }: { second: boolean }) => (
      <>
        <WindowChatPanel key="a" windowId={5} onOpenTerminal={() => {}} />
        {second ? <WindowChatPanel key="b" windowId={5} onOpenTerminal={() => {}} /> : null}
      </>
    );
    const view = render(<Two second />);
    await eventually(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
    view.rerender(<Two second={false} />);
    await eventually(() => expect(screen.getAllByRole('textbox')).toHaveLength(1));
    await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
    requests = [];

    send(screen.getByRole('textbox'), 'hello');
    await eventually(() => expect(inputCalls()).toHaveLength(1));
    await act(async () => { await new Promise((done) => setTimeout(done, 60)); });
    const steps = requests.map((request) => {
      if (request.url.endsWith('/window-input')) return `input:${(request.body as { text: string }).text}`;
      if (request.url.includes('/api/transcripts/') && request.url.includes('offset=')) return 'read';
      return 'other';
    });
    const sentAt = steps.indexOf('input:hello');
    expect(sentAt).toBeGreaterThan(0);
    expect(steps.slice(0, sentAt)).toContain('read');
    expect(steps.slice(sentAt + 1)).toContain('read');
  });

  it('5. keeps window 5\'s unknown, sent and refusal reason across established conversations 5 → 6 → 5', async () => {
    resolveAnswer = (url) => (/[?&]windowId=6\b/.test(url) ? resolved('s6', '%2') : resolved('s5', '%1'));
    transcriptAnswer = () => page([], { startOffset: 0, nextOffset: 0 });
    inputHandler = (body) => {
      const text = (body as { text: string }).text;
      if (text === 'sent-ok') return json(200, { ok: true });
      if (text === 'unsure') throw new TypeError('network down');
      if (text === 'denied') return json(409, { error: 'the pane is closed' });
      return json(200, { ok: true });
    };
    const view = render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'sent-ok');
    await eventually(() => expect(inputCalls()).toHaveLength(1));
    await eventually(() => expect(screen.getByText('sent-ok')).toBeInTheDocument());
    send(input, 'unsure');
    await eventually(() => expect(hasAlert('届いたか確認できません。端末を確かめてください')).toBe(true));
    send(input, 'denied');
    await eventually(() => expect(hasAlert('the pane is closed')).toBe(true));
    await eventually(() => expect(input.value).toBe('denied'));

    view.rerender(<WindowChatPanel windowId={6} onOpenTerminal={() => {}} />);
    await eventually(() => expect(screen.queryByText('unsure')).toBeNull());
    await eventually(() => expect(screen.getByRole('textbox')).toBeInTheDocument());
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
    expect(alerts()).toEqual([]);

    view.rerender(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    await eventually(() => expect(screen.getByText('unsure')).toBeInTheDocument());
    expect(screen.getByText('sent-ok')).toBeInTheDocument();
    expect(hasAlert('the pane is closed')).toBe(true);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('denied');
  });

  it('6a. drops a sending bubble when the conversation changes and the send is accepted', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    const view = render(conversation('s1'));
    const input = await screen.findByRole('textbox');
    send(input, 'hello');
    expect(screen.getByText('hello')).toBeInTheDocument();
    view.rerender(conversation('s2'));
    expect(await screen.findByText('hello')).toBeInTheDocument();
    await act(async () => { answer.resolve(json(200, { ok: true })); await Promise.resolve(); });
    await eventually(() => expect(screen.queryByText('hello')).toBeNull());
  });

  it('6b. keeps a sending bubble as unknown when the conversation changes and the outcome is unknown', async () => {
    let rejectSend!: (error: unknown) => void;
    inputHandler = () => new Promise<Response>((_resolve, reject) => { rejectSend = reject; });
    const view = render(conversation('s1'));
    const input = await screen.findByRole('textbox');
    send(input, 'hello');
    expect(screen.getByText('hello')).toBeInTheDocument();
    view.rerender(conversation('s2'));
    expect(await screen.findByText('hello')).toBeInTheDocument();
    await act(async () => { rejectSend(new TypeError('network down')); await Promise.resolve(); });
    await eventually(() => expect(hasAlert('届いたか確認できません。端末を確かめてください')).toBe(true));
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(inputCalls()).toHaveLength(1);
  });

  it('6c. returns a sending bubble to the input with its reason when the conversation changes and the send is refused', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    const view = render(conversation('s1'));
    const input = await screen.findByRole('textbox');
    send(input, 'hello');
    expect(screen.getByText('hello')).toBeInTheDocument();
    view.rerender(conversation('s2'));
    expect(await screen.findByText('hello')).toBeInTheDocument();
    await act(async () => { answer.resolve(json(409, { error: 'the pane is busy' })); await Promise.resolve(); });
    await eventually(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello'));
    expect(hasAlert('the pane is busy')).toBe(true);
    expect(Array.from(document.querySelectorAll('.thread-bubble'))).toEqual([]);
  });

  it('7. keeps refused text and reason after the conversation resolves just afterwards', async () => {
    vi.useFakeTimers();
    let resolvedNow = false;
    resolveAnswer = () => (resolvedNow ? resolvedClaude : paneOnly);
    transcriptAnswer = () => page([]);
    const refusal = deferred<Response>();
    inputHandler = () => refusal.promise;
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    await pass(50);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    await pass(10);
    expect(inputCalls()).toHaveLength(1);
    await act(async () => { refusal.resolve(json(409, { error: 'the pane is busy' })); await Promise.resolve(); });
    await pass(10);
    expect(input.value).toBe('hello');
    expect(screen.getByRole('alert')).toHaveTextContent('the pane is busy');

    resolvedNow = true;
    await pass(3000);
    await pass(100);
    const sessionInput = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(sessionInput).not.toBe(input);
    expect(sessionInput.value).toBe('hello');
    expect(screen.getByRole('alert')).toHaveTextContent('the pane is busy');
    expect(localStorage.getItem('azito.transcript.draft.s1')).toBe('hello');
    expect(localStorage.getItem('azito.transcript.draft.window-5')).toBeNull();
  });

  it('8. keeps a draft written before the conversation resolves', async () => {
    vi.useFakeTimers();
    let resolvedNow = false;
    resolveAnswer = () => (resolvedNow ? resolvedClaude : paneOnly);
    transcriptAnswer = () => page([]);
    inputHandler = () => json(200, { ok: true });
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    await pass(50);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    await pass(10);
    fireEvent.change(input, { target: { value: 'still writing' } });
    expect(input.value).toBe('still writing');

    resolvedNow = true;
    await pass(3000);
    await pass(100);
    const sessionInput = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(sessionInput).not.toBe(input);
    expect(sessionInput.value).toBe('still writing');
    expect(localStorage.getItem('azito.transcript.draft.s1')).toBe('still writing');
    expect(localStorage.getItem('azito.transcript.draft.window-5')).toBeNull();
  });

  it('9. marks window-input unknown after 60 seconds and returns the messages behind it to the input', async () => {
    vi.useFakeTimers();
    inputHandler = () => new Promise<Response>(() => {});
    render(conversation('s1'));
    await pass(50);
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    send(input, 'first');
    send(input, 'second');
    await pass(10);
    expect(inputCalls()).toHaveLength(1);
    const signal = inputCalls()[0].signal;
    expect(signal?.aborted).toBe(false);

    await pass(59_000);
    expect(hasAlert('届いたか確認できません。端末を確かめてください')).toBe(false);
    expect(screen.getByText('first')).toBeInTheDocument();
    expect(screen.getByText('second')).toBeInTheDocument();
    expect(screen.getByText('送信待ち')).toBeInTheDocument();

    await pass(2_000);
    await pass(10);
    expect(signal?.aborted).toBe(true);
    expect(hasAlert('届いたか確認できません。端末を確かめてください')).toBe(true);
    expect(hasAlert('前の文を送れたか確認できないため、この文は送っていません')).toBe(true);
    expect(input.value).toBe('second');
    expect(inputCalls()).toHaveLength(1);
  });

  it('4b. keeps the new send unknown when the terminal typed the same text first after a panel was closed', async () => {
    vi.useFakeTimers();
    let terminalRecorded = false;
    resolveAnswer = () => resolvedClaude;
    inputHandler = () => { throw new TypeError('network down'); };
    transcriptAnswer = (url) => {
      const match = /[?&]offset=(\d+)/.exec(url);
      if (!match) return page([], { startOffset: 0, nextOffset: 10 });
      const offset = Number(match[1]);
      if (offset === 10 && terminalRecorded) {
        return page([userEntry('t1', 'hello', new Date(Date.now()).toISOString())], { startOffset: 10, nextOffset: 20 });
      }
      return page([], { startOffset: offset, nextOffset: offset + 10 });
    };
    const Two = ({ second }: { second: boolean }) => (
      <StrictMode>
        <>
          <WindowChatPanel key="a" windowId={5} onOpenTerminal={() => {}} />
          {second ? <WindowChatPanel key="b" windowId={5} onOpenTerminal={() => {}} /> : null}
        </>
      </StrictMode>
    );
    const view = render(<Two second />);
    await pass(50);
    expect(screen.getAllByRole('textbox')).toHaveLength(2);
    view.rerender(<Two second={false} />);
    await pass(30);
    expect(screen.getAllByRole('textbox')).toHaveLength(1);

    terminalRecorded = true;
    send(screen.getByRole('textbox') as HTMLTextAreaElement, 'hello');
    await pass(10);
    expect(inputCalls()).toHaveLength(1);
    expect(hasAlert('届いたか確認できません。端末を確かめてください')).toBe(true);
    expect(screen.getAllByText('hello')).toHaveLength(2);
  });

  it('10. refused text goes to the sending input only when both inputs are visible', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    resolveAnswer = () => paneOnly;
    render(
      <StrictMode>
        <>
          <WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible />
          <WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible />
        </>
      </StrictMode>,
    );
    await eventually(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
    const [left, right] = screen.getAllByRole('textbox') as HTMLTextAreaElement[];
    fireEvent.change(left, { target: { value: 'a long draft on the left' } });
    send(right, 'hello');
    await eventually(() => expect(inputCalls()).toHaveLength(1));
    await act(async () => { answer.resolve(json(409, { error: 'the pane is busy' })); await Promise.resolve(); });
    await eventually(() => expect(right.value).toBe('hello'));
    expect(left.value).toBe('a long draft on the left');
    expect(hasAlert('the pane is busy')).toBe(true);
  });

  it('10b. an unknown message taken back goes to the input that sent it only', async () => {
    inputHandler = () => { throw new TypeError('network down'); };
    resolveAnswer = () => paneOnly;
    render(
      <StrictMode>
        <>
          <div data-testid="left"><WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible /></div>
          <div data-testid="right"><WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible /></div>
        </>
      </StrictMode>,
    );
    await eventually(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
    const left = within(screen.getByTestId('left')).getByRole('textbox') as HTMLTextAreaElement;
    const right = within(screen.getByTestId('right')).getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(left, { target: { value: 'another draft on the left' } });
    send(right, 'hello');
    await eventually(() => expect(hasAlert('届いたか確認できません。端末を確かめてください')).toBe(true));
    fireEvent.click(within(screen.getByTestId('right')).getByRole('button', { name: '入力欄に戻す' }));
    await eventually(() => expect(right.value).toBe('hello'));
    expect(left.value).toBe('another draft on the left');
  });

  it('11. keeps each input\'s own draft through hiding and showing one of them', async () => {
    resolveAnswer = () => paneOnly;
    const Two = ({ bVisible }: { bVisible: boolean }) => (
      <StrictMode>
        <>
          <div data-testid="a"><WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible /></div>
          <div data-testid="b"><WindowChatPanel windowId={5} onOpenTerminal={() => {}} isVisible={bVisible} /></div>
        </>
      </StrictMode>
    );
    const view = render(<Two bVisible />);
    await eventually(() => expect(screen.getAllByRole('textbox')).toHaveLength(2));
    const a = () => within(screen.getByTestId('a')).getByRole('textbox') as HTMLTextAreaElement;
    const b = () => within(screen.getByTestId('b')).getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(b(), { target: { value: 'draft b' } });
    view.rerender(<Two bVisible={false} />);
    fireEvent.change(a(), { target: { value: 'draft a' } });
    view.rerender(<Two bVisible />);
    await eventually(() => expect(b().value).toBe('draft b'));
    expect(a().value).toBe('draft a');
  });

  it('12. keeps text typed just before another instance of the window mounts and the conversation resolves', async () => {
    vi.useFakeTimers();
    resolveAnswer = () => paneOnly;
    const panel = (key: string) => <WindowChatPanel key={key} windowId={5} onOpenTerminal={() => {}} />;
    const view = render(<StrictMode><div data-testid="first">{panel('a1')}</div></StrictMode>);
    await pass(50);
    const input = within(screen.getByTestId('first')).getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'written just now' } });
    view.rerender(<StrictMode><div data-testid="first">{panel('a1')}</div><div data-testid="second">{panel('b1')}</div></StrictMode>);
    await pass(20);
    expect(within(screen.getByTestId('second')).getByRole('textbox')).toBeInTheDocument();
    resolveAnswer = () => resolvedClaude;
    view.rerender(<StrictMode><div data-testid="first">{panel('a2')}</div><div data-testid="second">{panel('b1')}</div></StrictMode>);
    await pass(50);
    const sessionInput = within(screen.getByTestId('first')).getByRole('textbox') as HTMLTextAreaElement;
    expect(sessionInput).not.toBe(input);
    expect(sessionInput.value).toBe('written just now');
    expect(localStorage.getItem('azito.transcript.draft.s1')).toBe('written just now');
    expect(localStorage.getItem('azito.transcript.draft.window-5')).toBeNull();
  });

  it('13. keeps both inputs\' different drafts when one finds the conversation first', async () => {
    vi.useFakeTimers();
    resolveAnswer = () => paneOnly;
    const panel = (key: string) => <WindowChatPanel key={key} windowId={5} onOpenTerminal={() => {}} />;
    const view = render(
      <StrictMode>
        <>
          <div data-testid="a">{panel('a1')}</div>
          <div data-testid="b">{panel('b1')}</div>
        </>
      </StrictMode>,
    );
    await pass(50);
    const a = () => within(screen.getByTestId('a')).getByRole('textbox') as HTMLTextAreaElement;
    const b = () => within(screen.getByTestId('b')).getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(a(), { target: { value: 'alpha' } });
    fireEvent.change(b(), { target: { value: 'beta' } });

    resolveAnswer = () => resolvedClaude;
    view.rerender(
      <StrictMode>
        <>
          <div data-testid="a">{panel('a2')}</div>
          <div data-testid="b">{panel('b1')}</div>
        </>
      </StrictMode>,
    );
    await pass(50);
    expect(a().value).toBe('alpha');
    expect(b().value).toBe('beta');

    view.rerender(
      <StrictMode>
        <>
          <div data-testid="a">{panel('a2')}</div>
          <div data-testid="b">{panel('b2')}</div>
        </>
      </StrictMode>,
    );
    await pass(50);
    expect(b().value).toContain('beta');
    expect(b().value).toContain('alpha');
    expect(a().value).toBe('alpha');
  });

  it('14. keeps a refused message and its reason across leaving the screen and coming back', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    resolveAnswer = () => paneOnly;
    const first = render(<StrictMode><WindowChatPanel windowId={5} onOpenTerminal={() => {}} /></StrictMode>);
    await eventually(() => expect(screen.getAllByRole('textbox')).toHaveLength(1));
    send(screen.getByRole('textbox') as HTMLTextAreaElement, 'hello');
    await eventually(() => expect(inputCalls()).toHaveLength(1));
    first.unmount();
    await act(async () => { answer.resolve(json(409, { error: 'the pane is busy' })); await Promise.resolve(); });
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    render(<StrictMode><WindowChatPanel windowId={5} onOpenTerminal={() => {}} /></StrictMode>);
    await eventually(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello'));
    expect(hasAlert('the pane is busy')).toBe(true);
  });
});
