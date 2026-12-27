// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useMemo } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import i18n from '../../i18n';
import ConversationView from './ConversationView';
import { useWindowEcho } from './windowEcho';
import { createWindowSendQueue } from './windowSendQueue';
import WindowChatPanel from './WindowChatPanel';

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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const terminal = () => render(<ConversationView windowId={5} sessionId="s1" agentType="claude" paneId="%1" agentDetected />);
function SubagentEchoHarness({ subagentId }: { subagentId?: string }) {
  const echo = useWindowEcho('harness');
  return (
    <>
      <button type="button" onClick={() => echo.begin('hello', new Set())}>echo</button>
      <ConversationView key={subagentId ?? 'parent'} windowId={5} sessionId="s1" agentType="claude" paneId="%1" agentDetected subagentId={subagentId} echo={echo} />
    </>
  );
}
const send = (input: HTMLElement, text: string) => {
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
};
const inputCalls = () => requests.filter((r) => r.url.endsWith('/window-input'));


function EchoToggleHarness({ subagent }: { subagent?: string }) {
  const echo = useWindowEcho('harness');
  const sendQueue = useMemo(() => createWindowSendQueue(), []);
  return (
    <ConversationView
      key={subagent ?? 'parent'}
      windowId={5}
      sessionId="s1"
      agentType="claude"
      paneId="%1"
      agentDetected
      subagentId={subagent}
      echo={echo}
      sendQueue={sendQueue}
    />
  );
}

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

  it('drops bubbles and pending answers when the conversation changes, and ignores the old answer', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    const view = terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'hello');
    expect(screen.getByText('hello')).toBeInTheDocument();

    view.rerender(<ConversationView windowId={5} sessionId="s2" agentType="claude" paneId="%1" agentDetected />);
    expect(screen.queryByText('hello')).toBeNull();
    await act(async () => { answer.resolve(json(200, { ok: true })); await Promise.resolve(); });
    expect(screen.queryByText('hello')).toBeNull();
    expect(Object.keys(localStorage).filter((key) => key.toLowerCase().includes('echo'))).toEqual([]);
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
    terminal();
    await screen.findByRole('textbox');
    expect(screen.queryByText('hello')).toBeNull();
  });

  it('keeps a pane-only message across the conversation switch and replaces it when the record has it', async () => {
    vi.useFakeTimers();
    let resolved = false;
    let recorded = false;
    resolveAnswer = () => (resolved
      ? { resolved: true, sessionId: 's1', agentType: 'claude', paneId: '%1', agentDetected: true }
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

  it('does not show or reconcile the parent conversation\'s echo on a subagent conversation', async () => {
    transcriptAnswer = (url) => (url.includes('/subagents/')
      ? page([userEntry('su1', 'hello')])
      : page([]));
    const view = render(<SubagentEchoHarness subagentId="a1" />);
    await screen.findByText('hello');
    fireEvent.click(screen.getByRole('button', { name: 'echo' }));
    expect(screen.getAllByText('hello')).toHaveLength(1);
    expect(screen.queryByText('送信中')).toBeNull();

    view.rerender(<SubagentEchoHarness />);
    expect(await screen.findByText('hello')).toBeInTheDocument();
  });

  it('shows the sent bubble in a pane-only window whose conversation log cannot be read', async () => {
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

  it('sends one bubble each time after a round trip to a subagent and back to the parent', async () => {
    let parentEntries: unknown[] = [];
    const pageAt = (entries: unknown[], url: string) => {
      const match = /[?&]offset=(\d+)/.exec(url);
      const offset = match ? Number(match[1]) : 0;
      return page(entries.slice(offset), { startOffset: offset, nextOffset: entries.length });
    };
    transcriptAnswer = (url) => {
      if (url.includes('/subagents/a1/entries')) return pageAt([userEntry('su1', 'subagent line')], url);
      return pageAt(parentEntries, url);
    };
    inputHandler = (body) => {
      const text = (body as { text: string }).text;
      parentEntries = [...parentEntries, userEntry(`u-${text}`, text)];
      return json(200, { ok: true });
    };
    const view = render(<EchoToggleHarness />);
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'first');
    await waitFor(() => expect(screen.getAllByText('first')).toHaveLength(1));
    expect(screen.queryByText('送信中')).toBeNull();

    view.rerender(<EchoToggleHarness subagent="a1" />);
    expect(await screen.findByText('subagent line')).toBeInTheDocument();
    expect(screen.queryByText('first')).toBeNull();

    view.rerender(<EchoToggleHarness />);
    await waitFor(() => expect(screen.getAllByText('first')).toHaveLength(1));
    expect(screen.queryByText('送信中')).toBeNull();
    send(await screen.findByRole('textbox') as HTMLTextAreaElement, 'second');
    await waitFor(() => expect(screen.getAllByText('second')).toHaveLength(1));
    expect(screen.queryByText('送信中')).toBeNull();
    expect(screen.getAllByText('first')).toHaveLength(1);
    expect(inputCalls().map((call) => (call.body as { text: string }).text)).toEqual(['first', 'second']);
  });

  it('does not take a same-text message typed in the terminal before the send for the sent one', async () => {
    vi.useFakeTimers();
    const pendingRead = deferred<Response>();
    const pendingInput = deferred<Response>();
    let accepted = false;
    inputHandler = () => { accepted = true; return pendingInput.promise; };
    transcriptAnswer = (url) => {
      const match = /[?&]offset=(\d+)/.exec(url);
      const offset = match ? Number(match[1]) : 0;
      if (offset === 0 && !match) return page([], { startOffset: 0, nextOffset: 10 });
      if (offset === 10) return page([], { startOffset: 10, nextOffset: 10 });
      return page([], { startOffset: 20, nextOffset: 20 });
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string, options?: RequestInit) => {
      const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined;
      requests.push({ url, body });
      if (url.endsWith('/window-input')) return inputHandler(body);
      if (url.includes('chat-commands')) return json(200, { commands: [] });
      if (url.includes('/api/transcripts/')) {
        const match = /[?&]offset=(\d+)/.exec(url);
        const offset = match ? Number(match[1]) : 0;
        if (offset === 10) return pendingRead.promise;
        if (offset === 20) {
          if (accepted) return json(200, page([userEntry('u1', 'hello')], { startOffset: 20, nextOffset: 30 }));
          return json(200, page([], { startOffset: 20, nextOffset: 20 }));
        }
        return json(200, page([], { startOffset: 0, nextOffset: 10 }));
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
      ? { resolved: true, sessionId: 's1', agentType: 'claude', paneId: '%1', agentDetected: true }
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

  it('replaces a local command bubble when the record has the command entry', async () => {
    let recorded = false;
    inputHandler = () => { recorded = true; return json(200, { ok: true }); };
    transcriptAnswer = (url) => (url.includes('offset=') || recorded
      ? page(recorded ? [{ uuid: 'c1', type: 'command', commandName: '/model opus', timestamp: new Date().toISOString(), blocks: [] }] : [], { startOffset: 100, nextOffset: 101 })
      : page([], { startOffset: 50, nextOffset: 100 }));
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, '/model opus');
    await waitFor(() => expect(screen.queryByText('送信中')).toBeNull());
    expect(screen.getAllByText('/model opus')).toHaveLength(1);
    expect(inputCalls()).toHaveLength(1);
  });

  it('sends one at a time, and puts both messages back in written order when the first is refused', async () => {
    const answer = deferred<Response>();
    inputHandler = () => answer.promise;
    terminal();
    const input = await screen.findByRole('textbox') as HTMLTextAreaElement;
    send(input, 'first');
    send(input, 'second');
    expect(screen.getAllByText('送信中')).toHaveLength(2);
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
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('hello')).toBeNull();
    expect(input.value).toBe('hello\n\ntyped meanwhile');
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
    expect(screen.queryByRole('alert')).toBeNull();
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

});
