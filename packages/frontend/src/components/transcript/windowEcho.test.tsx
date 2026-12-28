// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import i18n from '../../i18n';
import ConversationView from './ConversationView';
import WindowChatPanel from './WindowChatPanel';
import { resetWindowOutboxes } from './windowOutbox';

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));

interface Sent { url: string; body: unknown }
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

beforeEach(async () => {
  localStorage.clear();
  resetWindowOutboxes();
  await i18n.changeLanguage('ja');
  requests = [];
  transcriptAnswer = () => page([]);
  resolveAnswer = () => ({ resolved: false, reason: 'no_recent_session', paneId: '%1', agentDetected: true });
  inputHandler = () => json(200, { ok: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
    const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined;
    requests.push({ url, body });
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

const terminal = () => render(<ConversationView windowId={5} sessionId="s1" agentType="claude" paneId="%1" agentDetected />);
const send = (input: HTMLElement, text: string) => {
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
};
const inputCalls = () => requests.filter((r) => r.url.endsWith('/window-input'));
const pageAt = (entries: unknown[], url: string) => {
  const match = /[?&]offset=(\d+)/.exec(url);
  const offset = match ? Number(match[1]) : 0;
  return page(entries.slice(offset), { startOffset: offset, nextOffset: entries.length });
};

function TerminalChatHarness({ windowId = 5 }: { windowId?: number }) {
  const [viewMode, setViewMode] = useState<'chat' | 'terminal'>('chat');
  if (viewMode === 'terminal') return <button type="button" onClick={() => setViewMode('chat')}>back to chat</button>;
  return (
    <WindowChatPanel
      windowId={windowId}
      onOpenTerminal={() => setViewMode('terminal')}
      viewMode={viewMode}
      onChangeViewMode={setViewMode}
    />
  );
}

const resolvedClaude = { resolved: true, sessionId: 's1', agentType: 'claude', paneId: '%1', agentDetected: true };
const worker = { id: 'a1', name: 'worker', description: 'does work', agentType: 'claude', model: null, status: 'finished' };

describe('the bubble of a message sent to a terminal window', () => {
  it('shows at once, empties the input, reads the record now, and is replaced by the recorded bubble without doubling', async () => {
    const answer = deferred<Response>();
    let recorded = false;
    inputHandler = () => { recorded = true; return answer.promise; };
    transcriptAnswer = (url) => (url.includes('offset=')
      ? page(recorded ? [userEntry('u1', 'hello')] : [], { startOffset: 100, nextOffset: 200 })
      : page([], { startOffset: 50, nextOffset: 100 }));
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');

    expect(input.value).toBe('');
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(screen.getByText('送信中')).toBeInTheDocument();

    await act(async () => { answer.resolve(json(200, { ok: true })); await Promise.resolve(); });
    await waitFor(() => expect(requests.some((r) => r.url.includes('offset=100'))).toBe(true));
    await waitFor(() => expect(screen.queryByText('送信中')).toBeNull());
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(inputCalls()).toHaveLength(1);
    expect(inputCalls()[0].body).toEqual({ windowId: 5, paneId: '%1', text: 'hello' });
  });

  it('puts a 4xx refusal back in front of what was typed meanwhile and shows the reason', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: 'typed meanwhile' } });

    await act(async () => { answer.resolve(json(409, { error: 'the pane is a shell' })); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('the pane is a shell'));
    expect(input.value).toBe('hello\n\ntyped meanwhile');
    expect(screen.queryByText('hello')).toBeNull();
    expect(screen.queryByText('送信中')).toBeNull();
    expect(inputCalls()).toHaveLength(1);
  });

  it('marks an unknown outcome, does not send again, and keeps what was typed meanwhile', async () => {
    inputHandler = () => { throw new TypeError('network down'); };
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    fireEvent.change(input, { target: { value: 'typed meanwhile' } });

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('届いたか確認できません。端末を確かめてください'));
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(input.value).toBe('typed meanwhile');
    expect(screen.queryByText('送信中')).toBeNull();
    expect(inputCalls()).toHaveLength(1);
    await new Promise((done) => setTimeout(done, 20));
    expect(inputCalls()).toHaveLength(1);
  });

  it('replaces an unknown bubble when the record has the message later', async () => {
    vi.useFakeTimers();
    inputHandler = () => { throw new TypeError('network down'); };
    let recorded = false;
    transcriptAnswer = (url) => (url.includes('offset=')
      ? page(recorded ? [userEntry('u1', 'hello', new Date(Date.now()).toISOString())] : [], { startOffset: 100, nextOffset: 200 })
      : page([], { startOffset: 50, nextOffset: 100 }));
    terminal();
    await pass(50);
    const input = screen.getByRole('textbox');
    send(input, 'hello');
    await pass(10);
    expect(screen.getByRole('alert')).toHaveTextContent('届いたか確認できません。端末を確かめてください');
    expect(screen.getByText('hello')).toBeInTheDocument();

    recorded = true;
    await pass(2000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getAllByText('hello')).toHaveLength(1);
  });

  it('quietly keeps a command the record never gets, and removes it when the next user message is recorded', async () => {
    vi.useFakeTimers();
    let next = false;
    transcriptAnswer = (url) => (url.includes('offset=')
      ? page(next ? [userEntry('u2', 'next message', new Date(Date.now()).toISOString())] : [], { startOffset: 100, nextOffset: 200 })
      : page([], { startOffset: 50, nextOffset: 100 }));
    terminal();
    await pass(50);
    const input = screen.getByRole('textbox');
    send(input, '/model opus');
    await pass(10);
    expect(screen.getByText('/model opus')).toBeInTheDocument();
    expect(screen.getByText('送信中')).toBeInTheDocument();

    await pass(30_005);
    expect(screen.getByText('/model opus')).toBeInTheDocument();
    expect(screen.queryByText('送信中')).toBeNull();

    next = true;
    await pass(2000);
    expect(screen.queryByText('/model opus')).toBeNull();
    expect(screen.getByText('next message')).toBeInTheDocument();
  });

  it('keeps a sending bubble when the conversation changes, and drops it once the send is accepted', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    const view = terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    expect(screen.getByText('hello')).toBeInTheDocument();

    view.rerender(<ConversationView windowId={5} sessionId="s2" agentType="claude" paneId="%1" agentDetected />);
    expect(await screen.findByText('hello')).toBeInTheDocument();
    await act(async () => { answer.resolve(json(200, { ok: true })); await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByText('hello')).toBeNull());
    expect(Object.keys(localStorage).filter((key) => key.toLowerCase().includes('echo'))).toEqual([]);
  });

  it('keeps a queued message when the conversation changes, and sends it after the one in flight settles', async () => {
    const first = deferred<Response>();
    inputHandler = (body) => ((body as { text?: string }).text === 'first' ? first.promise : json(200, { ok: true }));
    const view = terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'first');
    send(input, 'second');
    await waitFor(() => expect(inputCalls()).toHaveLength(1));
    expect(screen.getByText('送信待ち')).toBeInTheDocument();

    view.rerender(<ConversationView windowId={5} sessionId="s2" agentType="claude" paneId="%1" agentDetected />);
    expect(await screen.findByText('second')).toBeInTheDocument();
    expect(screen.getByText('first')).toBeInTheDocument();
    expect(screen.getByText('送信待ち')).toBeInTheDocument();

    await act(async () => { first.resolve(json(200, { ok: true })); await Promise.resolve(); });
    await waitFor(() => expect(inputCalls()).toHaveLength(2));
    expect((inputCalls()[1].body as { text: string }).text).toBe('second');
    await waitFor(() => expect(screen.queryByText('first')).toBeNull());
    expect(screen.getByText('second')).toBeInTheDocument();
  });

  it('does not leave a bubble after a reload (it is not persisted)', async () => {
    const silent = () => { throw new TypeError('network down'); };
    inputHandler = silent;
    const first = terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    await waitFor(() => expect(screen.getByText('hello')).toBeInTheDocument());
    first.unmount();

    inputHandler = () => json(200, { ok: true });
    // A reload starts the page afresh: nothing of the module's outboxes survives.
    resetWindowOutboxes();
    terminal();
    await screen.findByRole('textbox');
    expect(screen.queryByText('hello')).toBeNull();
  });

  it('keeps a pane-only message across the conversation switch and replaces it when the record has it', async () => {
    vi.useFakeTimers();
    let resolved = false;
    let recorded = false;
    resolveAnswer = () => (resolved
      ? resolvedClaude
      : { resolved: false, reason: 'no_recent_session', paneId: '%1', agentDetected: true });
    transcriptAnswer = (url) => {
      if (url.includes('offset=')) {
        return page(recorded ? [userEntry('u1', 'hello', new Date(Date.now()).toISOString())] : [], { startOffset: 100, nextOffset: 200 });
      }
      return page([], { startOffset: 0, nextOffset: 100 });
    };
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    await pass(50);
    const input = screen.getByRole('textbox');
    send(input, 'hello');
    await pass(10);
    expect((input as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(screen.getByText('送信中')).toBeInTheDocument();

    resolved = true;
    await pass(3000);
    await pass(100);
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '会話ログ' })).toBeInTheDocument();

    recorded = true;
    await pass(2000);
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(screen.queryByText('送信中')).toBeNull();
  });

  it('shows a sent bubble in a pane-only window whose conversation log cannot be read', async () => {
    resolveAnswer = () => ({ resolved: false, reason: 'agent_unreachable', paneId: '%1', agentDetected: true });
    transcriptAnswer = () => page([]);
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    const input = await screen.findByRole('textbox');
    expect(screen.getByText('エージェントサーバーに接続できません（オフライン）')).toBeInTheDocument();
    send(input, 'hello');
    await waitFor(() => expect(screen.getByText('hello')).toBeInTheDocument());
    expect((input as HTMLTextAreaElement).value).toBe('');
    expect(inputCalls()).toHaveLength(1);
  });

  it('replaces a local command bubble with a command row when the record has the entry', async () => {
    let recorded = false;
    inputHandler = () => { recorded = true; return json(200, { ok: true }); };
    transcriptAnswer = (url) => (url.includes('offset=') || recorded
      ? page(recorded ? [{ uuid: 'c1', type: 'command', commandName: '/model opus', timestamp: new Date().toISOString(), blocks: [] }] : [], { startOffset: 100, nextOffset: 101 })
      : page([], { startOffset: 50, nextOffset: 100 }));
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, '/model opus');
    await waitFor(() => expect(screen.queryByText('送信中')).toBeNull());
    const chip = screen.getByText('/model opus');
    expect(chip.closest('.raised-surface')).not.toBeNull();
    expect(chip.closest('.thread-bubble')).toBeNull();
    expect(inputCalls()).toHaveLength(1);
  });

  it('shows a recorded skill command as a command row, not a user bubble', async () => {
    transcriptAnswer = () => page([{
      uuid: 'c1',
      type: 'command',
      commandName: '/azt-issue',
      timestamp: new Date().toISOString(),
      blocks: [{ kind: 'text', text: 'command output' }],
    }]);
    terminal();
    const chip = await screen.findByText('/azt-issue');
    expect(chip.closest('.raised-surface')).not.toBeNull();
    expect(chip.closest('.thread-bubble')).toBeNull();
    expect(screen.getByText('command output')).toBeInTheDocument();
  });

  it('sends one at a time, and puts both messages back in written order when the first is refused', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'first');
    send(input, 'second');
    expect(screen.getAllByText('送信中')).toHaveLength(1);
    expect(screen.getAllByText('送信待ち')).toHaveLength(1);
    await waitFor(() => expect(inputCalls()).toHaveLength(1));
    await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
    expect(inputCalls()).toHaveLength(1);
    expect((inputCalls()[0].body as { text: string }).text).toBe('first');

    await act(async () => { answer.resolve(json(409, { error: 'the pane is busy' })); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('the pane is busy'));
    expect(input.value).toBe('first\n\nsecond');
    expect(screen.queryByText('first')).toBeNull();
    expect(screen.queryByText('second')).toBeNull();
    expect(screen.queryByText('送信中')).toBeNull();
    expect(screen.queryByText('送信待ち')).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: /送信/ })).toBeEnabled());
    await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
    expect(inputCalls()).toHaveLength(1);
  });

  it('does not send the second message after an unknown first, and puts the second back with the reason', async () => {
    inputHandler = () => { throw new TypeError('network down'); };
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'first');
    send(input, 'second');
    await waitFor(() => expect(screen.getByText('届いたか確認できません。端末を確かめてください')).toBeInTheDocument());
    expect(screen.getByText('前の文を送れたか確認できないため、この文は送っていません')).toBeInTheDocument();
    expect(inputCalls()).toHaveLength(1);
    expect(input.value).toBe('second');
    expect(Array.from(document.querySelectorAll('.thread-bubble'), (el) => el.textContent)).toEqual(['first']);
    await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
    expect(inputCalls()).toHaveLength(1);
  });

  it('puts an unknown bubble back into the input on request, without sending it again', async () => {
    inputHandler = () => { throw new TypeError('network down'); };
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    fireEvent.change(input, { target: { value: 'typed meanwhile' } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('届いたか確認できません。端末を確かめてください'));

    fireEvent.click(screen.getByRole('button', { name: '入力欄に戻す' }));
    await waitFor(() => expect(input.value).toBe('hello\n\ntyped meanwhile'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('hello')).toBeNull();
    await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
    expect(inputCalls()).toHaveLength(1);
  });

  it('drops an unknown bubble on request and keeps what was typed meanwhile', async () => {
    inputHandler = () => { throw new TypeError('network down'); };
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    fireEvent.change(input, { target: { value: 'typed meanwhile' } });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('届いたか確認できません。端末を確かめてください'));

    fireEvent.click(screen.getByRole('button', { name: '消す' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByText('hello')).toBeNull();
    expect(input.value).toBe('typed meanwhile');
    await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
    expect(inputCalls()).toHaveLength(1);
  });

  it('never sends a message still waiting for one window into another window after a switch', async () => {
    const firstAnswer = deferred<Response>();
    resolveAnswer = (url) => {
      const windowId = /windowId=(\d+)/.exec(url)?.[1];
      return { resolved: false, reason: 'no_recent_session', paneId: windowId === '6' ? '%2' : '%1', agentDetected: true };
    };
    inputHandler = (body) => ((body as { text: string }).text === 'first' ? firstAnswer.promise : json(200, { ok: true }));
    const view = render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    const input = await screen.findByRole('textbox');
    send(input, 'first');
    send(input, 'second');
    await waitFor(() => expect(inputCalls()).toHaveLength(1));

    view.rerender(<WindowChatPanel windowId={6} onOpenTerminal={() => {}} />);
    await waitFor(() => expect(screen.getByText('まだ会話がありません')).toBeInTheDocument());
    expect(inputCalls()).toHaveLength(1);

    await act(async () => { firstAnswer.resolve(json(200, { ok: true })); await Promise.resolve(); });
    await waitFor(() => expect(inputCalls()).toHaveLength(2));
    expect(inputCalls().map((call) => call.body)).toEqual([
      { windowId: 5, paneId: '%1', text: 'first' },
      { windowId: 5, paneId: '%1', text: 'second' },
    ]);
  });

  it('does not take a same-text message typed in the terminal before the send for the sent one', async () => {
    vi.useFakeTimers();
    const pendingRead = deferred<Response>();
    const pendingInput = deferred<Response>();
    let accepted = false;
    inputHandler = () => { accepted = true; return pendingInput.promise; };
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined;
      requests.push({ url, body });
      if (url.endsWith('/window-input')) return inputHandler(body);
      if (url.includes('chat-commands')) return json(200, { commands: [] });
      if (url.includes('/api/transcripts/')) {
        const match = /[?&]offset=(\d+)/.exec(url);
        const offset = match ? Number(match[1]) : 0;
        if (!match) return json(200, page([], { startOffset: 0, nextOffset: 10 }));
        if (offset === 10) return pendingRead.promise;
        if (offset === 20) {
          if (accepted) return json(200, page([userEntry('u1', 'hello')], { startOffset: 20, nextOffset: 30 }));
          return json(200, page([], { startOffset: 20, nextOffset: 20 }));
        }
        return json(200, page([], { startOffset: offset, nextOffset: offset }));
      }
      return json(200, {});
    }));
    terminal();
    await pass(50);
    const input = screen.getByRole('textbox');
    await pass(2000);
    expect(requests.some((r) => r.url.includes('offset=10'))).toBe(true);

    send(input, 'hello');
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(screen.getByText('送信中')).toBeInTheDocument();
    const typedEarlier = new Date(Date.now() - 60_000).toISOString();
    await act(async () => {
      pendingRead.resolve(json(200, page([userEntry('t1', 'hello', typedEarlier)], { startOffset: 10, nextOffset: 20 })));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(inputCalls()).toHaveLength(1);
    expect(screen.getAllByText('hello')).toHaveLength(2);
    expect(screen.getByText('送信中')).toBeInTheDocument();

    await act(async () => {
      pendingInput.resolve(json(200, { ok: true }));
      await Promise.resolve();
    });
    await pass(20);
    expect(screen.getAllByText('hello')).toHaveLength(2);
    expect(screen.queryByText('送信中')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(inputCalls()).toHaveLength(1);
  });

  it.each([2 * 60_000, -2 * 60_000])('matches the record while the conversation is not known when the browser clock is off by %i ms', async (skew) => {
    vi.useFakeTimers();
    let resolved = false;
    resolveAnswer = () => (resolved
      ? resolvedClaude
      : { resolved: false, reason: 'no_recent_session', paneId: '%1', agentDetected: true });
    const sentAt = Date.now();
    transcriptAnswer = (url) => {
      if (url.includes('offset=') || url.includes('/api/transcripts/claude/s1')) {
        return page([userEntry('u1', 'hello', new Date(sentAt + skew).toISOString())], { startOffset: 0, nextOffset: 1 });
      }
      return page([], { startOffset: 0, nextOffset: 0 });
    };
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    await pass(50);
    const input = screen.getByRole('textbox');
    send(input, 'hello');
    await pass(10);
    expect(screen.getByText('送信中')).toBeInTheDocument();

    resolved = true;
    await pass(3000);
    await pass(200);
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(screen.queryByText('送信中')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the window outbox across views', () => {
  it('does not show or reconcile the parent conversation\'s echo on a subagent conversation', async () => {
    transcriptAnswer = (url) => {
      if (url.includes('/subagents?')) return { sessionId: 's1', subagents: [worker] };
      if (url.includes('/subagents/')) return page([userEntry('su1', 'hello')]);
      return page([]);
    };
    resolveAnswer = () => resolvedClaude;
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    const input = await screen.findByRole('textbox');
    send(input, 'hello');
    await waitFor(() => expect(inputCalls()).toHaveLength(1));
    expect(screen.getAllByText('hello')).toHaveLength(1);

    fireEvent.click(await screen.findByRole('button', { name: /worker/ }));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeDisabled());
    expect(screen.getByText('hello')).toBeInTheDocument();
    expect(screen.queryByText('送信中')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '親の会話' }));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    expect(screen.getByText('hello')).toBeInTheDocument();
  });

  it('keeps the first message pending across the parent → subagent → parent round trip and takes the record added meanwhile once', async () => {
    let parentEntries: unknown[] = [];
    let pending: (() => void) | null = null;
    transcriptAnswer = (url) => {
      if (url.includes('/subagents?')) return { sessionId: 's1', subagents: [worker] };
      if (url.includes('/subagents/a1/entries')) return pageAt([userEntry('su1', 'subagent line')], url);
      return pageAt(parentEntries, url);
    };
    resolveAnswer = () => resolvedClaude;
    inputHandler = (body) => {
      const text = (body as { text: string }).text;
      if (text === 'first') {
        return new Promise<Response>((resolve) => { pending = () => resolve(json(200, { ok: true })); });
      }
      parentEntries = [...parentEntries, userEntry(`u-${text}`, text)];
      return json(200, { ok: true });
    };
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    const input = await screen.findByRole('textbox');
    send(input, 'first');
    await waitFor(() => expect(inputCalls()).toHaveLength(1));
    expect(screen.getByText('first')).toBeInTheDocument();
    expect(screen.getByText('送信中')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: /worker/ }));
    await screen.findByText('subagent line');
    expect(screen.queryByText('first')).toBeNull();

    parentEntries = [userEntry('u1', 'first')];
    fireEvent.click(screen.getByRole('button', { name: '親の会話' }));
    await waitFor(() => expect(screen.getAllByText('first')).toHaveLength(1));
    expect(screen.queryByText('送信中')).toBeNull();
    await act(async () => { pending?.(); await Promise.resolve(); });
    expect(screen.getAllByText('first')).toHaveLength(1);

    send(await screen.findByRole('textbox'), 'second');
    await waitFor(() => expect(screen.getAllByText('second')).toHaveLength(1));
    expect(screen.queryByText('送信中')).toBeNull();
    await waitFor(() => expect(inputCalls().length).toBe(2));
    expect(inputCalls().map((call) => (call.body as { text: string }).text)).toEqual(['first', 'second']);
  });

  it('keeps one window-input in flight at a time across a terminal ↔ chat round trip and sends in written order', async () => {
    const pending = new Map<string, () => void>();
    let active = 0;
    let maxActive = 0;
    inputHandler = (body) => {
      const text = (body as { text: string }).text;
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<Response>((resolve) => {
        pending.set(text, () => { active -= 1; resolve(json(200, { ok: true })); });
      });
    };
    render(<TerminalChatHarness />);
    const input = await screen.findByRole('textbox');
    send(input, 'one');
    await waitFor(() => expect(inputCalls().length).toBe(1));
    send(input, 'two');
    expect(screen.getByText('送信待ち')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '端末' }));
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'back to chat' }));
    send(await screen.findByRole('textbox'), 'three');
    expect(inputCalls().length).toBe(1);

    await act(async () => { pending.get('one')?.(); await Promise.resolve(); });
    await waitFor(() => expect(inputCalls().length).toBe(2));
    await act(async () => { pending.get('two')?.(); await Promise.resolve(); });
    await waitFor(() => expect(inputCalls().length).toBe(3));
    await act(async () => { pending.get('three')?.(); await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByText('送信待ち')).toBeNull());
    expect(inputCalls().map((call) => (call.body as { text: string }).text)).toEqual(['one', 'two', 'three']);
    expect(maxActive).toBe(1);
  });

  it('keeps one window-input in flight at a time across window 5 → 6 → 5 and sends in written order', async () => {
    const pending = new Map<string, () => void>();
    let active = 0;
    let maxActive = 0;
    resolveAnswer = (url) => {
      const windowId = /windowId=(\d+)/.exec(url)?.[1];
      return { resolved: false, reason: 'no_recent_session', paneId: windowId === '6' ? '%2' : '%1', agentDetected: true };
    };
    inputHandler = (body) => {
      const text = (body as { text: string }).text;
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<Response>((resolve) => {
        pending.set(text, () => { active -= 1; resolve(json(200, { ok: true })); });
      });
    };
    const view = render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    const input = await screen.findByRole('textbox');
    send(input, 'one');
    await waitFor(() => expect(inputCalls().length).toBe(1));
    send(input, 'two');

    view.rerender(<WindowChatPanel windowId={6} onOpenTerminal={() => {}} />);
    await waitFor(() => expect(screen.getByText('まだ会話がありません')).toBeInTheDocument());
    view.rerender(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    send(await screen.findByRole('textbox'), 'three');
    expect(inputCalls().length).toBe(1);

    await act(async () => { pending.get('one')?.(); await Promise.resolve(); });
    await waitFor(() => expect(inputCalls().length).toBe(2));
    await act(async () => { pending.get('two')?.(); await Promise.resolve(); });
    await waitFor(() => expect(inputCalls().length).toBe(3));
    await act(async () => { pending.get('three')?.(); await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByText('送信待ち')).toBeNull());
    expect(inputCalls().map((call) => call.body)).toEqual([
      { windowId: 5, paneId: '%1', text: 'one' },
      { windowId: 5, paneId: '%1', text: 'two' },
      { windowId: 5, paneId: '%1', text: 'three' },
    ]);
    expect(maxActive).toBe(1);
  });

  it('puts a refusal after the conversation is found into the current session input with its reason', async () => {
    vi.useFakeTimers();
    let resolved = false;
    const firstAnswer = deferred<Response>();
    resolveAnswer = () => (resolved
      ? resolvedClaude
      : { resolved: false, reason: 'no_recent_session', paneId: '%1', agentDetected: true });
    transcriptAnswer = () => page([]);
    inputHandler = (body) => ((body as { text: string }).text === 'first' ? firstAnswer.promise : json(409, { error: 'the pane is busy' }));
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    await pass(50);
    const input = screen.getByRole('textbox');
    send(input, 'first');
    send(input, 'second');
    await pass(10);
    expect(inputCalls()).toHaveLength(1);

    resolved = true;
    await pass(3000);
    await pass(100);
    const sessionInput = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(sessionInput).not.toBe(input);
    fireEvent.change(sessionInput, { target: { value: 'typed' } });

    await act(async () => { firstAnswer.resolve(json(200, { ok: true })); await Promise.resolve(); });
    await pass(20);
    expect(screen.getByRole('alert')).toHaveTextContent('the pane is busy');
    expect(sessionInput.value).toBe('second\n\ntyped');
    expect(screen.queryByText('second')).toBeNull();
  });

  it('holds a refusal while a subagent is shown and puts it into the parent input on returning', async () => {
    const answer = deferred<Response>();
    transcriptAnswer = (url) => {
      if (url.includes('/subagents?')) return { sessionId: 's1', subagents: [worker] };
      if (url.includes('/subagents/')) return page([]);
      return page([]);
    };
    resolveAnswer = () => resolvedClaude;
    inputHandler = () => answer.promise;
    render(<WindowChatPanel windowId={5} onOpenTerminal={() => {}} />);
    const input = await screen.findByRole('textbox');
    send(input, 'hello');
    await waitFor(() => expect(inputCalls()).toHaveLength(1));

    fireEvent.click(await screen.findByRole('button', { name: /worker/ }));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeDisabled());
    await act(async () => { answer.resolve(json(409, { error: 'refused while reading a subagent' })); await Promise.resolve(); });
    expect(screen.queryByText('refused while reading a subagent')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '親の会話' }));
    await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
    await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('hello'));
    expect(screen.getByRole('alert')).toHaveTextContent('refused while reading a subagent');
    expect(Array.from(document.querySelectorAll('.thread-bubble'))).toEqual([]);
  });

  it('keeps a queued bubble when the terminal types the same text meanwhile, and marks it unknown if it is not sent', async () => {
    vi.useFakeTimers();
    const firstAnswer = deferred<Response>();
    let terminalRecorded = false;
    let recorded = false;
    inputHandler = (body) => {
      const text = (body as { text: string }).text;
      if (text === 'first') { recorded = true; return firstAnswer.promise; }
      throw new TypeError('network down');
    };
    transcriptAnswer = (url) => {
      const match = /[?&]offset=(\d+)/.exec(url);
      if (!match) return page([], { startOffset: 0, nextOffset: 10 });
      const offset = Number(match[1]);
      if (offset === 10 && terminalRecorded) {
        return page([userEntry('t1', 'second', new Date(Date.now()).toISOString())], { startOffset: 10, nextOffset: 20 });
      }
      if (offset === 10) {
        return recorded ? page([], { startOffset: 10, nextOffset: 20 }) : page([], { startOffset: 10, nextOffset: 10 });
      }
      return page([], { startOffset: offset, nextOffset: offset });
    };
    terminal();
    await pass(50);
    const input = screen.getByRole('textbox');
    send(input, 'first');
    send(input, 'second');
    await pass(10);
    expect(screen.getAllByText('first')).toHaveLength(1);
    expect(screen.getAllByText('second')).toHaveLength(1);
    expect(screen.getByText('送信待ち')).toBeInTheDocument();

    terminalRecorded = true;
    await pass(2000);
    expect(screen.getAllByText('second')).toHaveLength(2);
    expect(screen.getByText('送信待ち')).toBeInTheDocument();

    await act(async () => { firstAnswer.resolve(json(200, { ok: true })); await Promise.resolve(); });
    await pass(10);
    expect(screen.getByRole('alert')).toHaveTextContent('届いたか確認できません。端末を確かめてください');
    expect(screen.queryByText('送信待ち')).toBeNull();
    expect(screen.getAllByText('second')).toHaveLength(2);
    expect(inputCalls()).toHaveLength(2);
  });

  it('sends after about two seconds when the read before sending does not return, and does not count that late read as known before', async () => {
    vi.useFakeTimers();
    const pendingRead = deferred<Response>();
    const sent: Sent[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined;
      sent.push({ url, body });
      if (url.endsWith('/window-input')) return json(200, { ok: true });
      if (url.includes('chat-commands')) return json(200, { commands: [] });
      if (url.includes('/api/transcripts/')) {
        const match = /[?&]offset=(\d+)/.exec(url);
        if (!match) return json(200, page([], { startOffset: 0, nextOffset: 10 }));
        const offset = Number(match[1]);
        if (offset === 10) return pendingRead.promise;
        return json(200, page([], { startOffset: offset, nextOffset: offset }));
      }
      return json(200, {});
    }));
    terminal();
    await pass(50);
    const input = screen.getByRole('textbox');
    send(input, 'hello');
    await pass(1900);
    expect(sent.filter((r) => r.url.endsWith('/window-input'))).toHaveLength(0);
    expect(screen.getByText('hello')).toBeInTheDocument();

    await pass(200);
    expect(sent.filter((r) => r.url.endsWith('/window-input'))).toHaveLength(1);
    await act(async () => {
      pendingRead.resolve(json(200, page([userEntry('u1', 'hello', new Date(Date.now()).toISOString())], { startOffset: 10, nextOffset: 20 })));
      await Promise.resolve();
    });
    await pass(10);
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(screen.queryByText('送信中')).toBeNull();
  });

  it('keeps the unknown mark when the first read failed and a later retry finds an old message with the same text', async () => {
    let transcriptCalls = 0;
    let inputCallCount = 0;
    const old = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined;
      requests.push({ url, body });
      if (url.endsWith('/window-input')) { inputCallCount += 1; throw new TypeError('network down'); }
      if (url.includes('chat-commands')) return json(200, { commands: [] });
      if (url.includes('/api/transcripts/')) {
        transcriptCalls += 1;
        if (transcriptCalls === 1) return json(503, { error: 'temporarily unavailable' });
        return json(200, page([userEntry('old1', 'hello', old)], { startOffset: 0, nextOffset: 1 }));
      }
      return json(200, {});
    }));
    terminal();
    const input = await screen.findByRole('textbox');
    send(input, 'hello');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('届いたか確認できません。端末を確かめてください'));
    expect(inputCallCount).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: '再試行' }));
    await waitFor(() => expect(screen.getAllByText('hello')).toHaveLength(2));
    expect(screen.getByRole('alert')).toHaveTextContent('届いたか確認できません。端末を確かめてください');
    expect(inputCallCount).toBe(1);
  });
});
