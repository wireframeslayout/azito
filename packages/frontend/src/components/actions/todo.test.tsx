// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { ToastProvider } from '../../hooks/useToast';
import { MIN_READ_GAP_MS } from '../threads/activity/useThreadActivity';
import ActionsTab from './ActionsTab';
import type { WaitingItem } from './actionTypes';
import type { ClosedAction } from './closedText';
import { REREAD_GAP_MS, SETTLE_MS } from './detail/useItemDetail';
import { actionDetail, confirmation, FakeHub } from './testing';
import { CHECKS_KEY } from './todoChecks';
import { CANCEL_ARM_MS } from './useSendAnswers';
import { GATHER_MS, WaitingItemsProvider } from './useWaitingItems';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  call: (() => {}) as unknown as FakeHub['call'],
  openChat: (() => {}) as (projectId: number, sessionId: number, title: string | null) => void,
  channel: new Set<Record<string, ((...args: unknown[]) => void) | undefined>>(),
}));

vi.mock('../../api/contractClient', () => ({ callApiWithStatus: (...args: Parameters<FakeHub['call']>) => mocks.call(...args) }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: mocks.openChat }) }));
vi.mock('../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => false, useAuthSelf: () => ({ loading: false }) }));
vi.mock('../../hooks/useNotificationChannel', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useNotificationChannel: (handlers: Record<string, never>) => {
      const ref = useRef(handlers);
      ref.current = handlers;
      useEffect(() => {
        const listener = new Proxy({}, { get: (_target, name: string) => ref.current[name] }) as Record<string, never>;
        mocks.channel.add(listener);
        return () => { mocks.channel.delete(listener); };
      }, []);
    },
  };
});

let hub: FakeHub;
let closed: ClosedAction[];
let closedQueries: unknown[];
let archivedAt: string | null;
let sessionReads: number;

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** The hub tells that something changed, and everything that reads again has read. */
const notify = async () => {
  act(() => { for (const handlers of mocks.channel) handlers.onWaitingItemsUpdated?.(); });
  await wait(GATHER_MS);
  await wait(REREAD_GAP_MS);
};
const click = async (element: Element) => {
  fireEvent.click(element);
  await settle();
};

const todo = (id: number, over: Partial<WaitingItem> = {}) => confirmation(id, {
  kind: 'todo', title: `Task ${id}`, commentable: 'with_choice', sessionId: 7,
  choices: [{ id: 'done', label: '済み', labelKey: 'done', recommended: false, answer: { action: 'done' } }], ...over,
});

const closedAction = (id: number, over: Partial<ClosedAction> = {}): ClosedAction => ({
  id, requestId: `r${id}`, threadId: 1, runId: null, sessionId: 7, kind: 'todo', title: `Closed ${id}`, detail: '', options: [], recommended: null,
  evidence: [], irreversible: false, blocks: null, rev: 1, state: 'done', answer: { action: 'done' }, withdrawnReason: null,
  createdAt: '2026-01-01 00:00:00', updatedAt: '2026-01-01 00:00:00', answeredAt: '2026-01-01 00:00:00', deliveredAt: '2026-01-01 00:00:01',
  deliveryReason: null, ...over,
});

const detail = () => screen.getByRole('region', { name: 'Detail' });
const done = () => within(detail()).getByRole('button', { name: 'Mark as done' });
const open = async (title: string) => {
  fireEvent.click(screen.getByText(title, { selector: '.action-row-title' }).closest('button')!);
  await wait(SETTLE_MS);
};

async function mount(threadId?: number) {
  const view = render(
    <MemoryRouter><ToastProvider>
      <HotkeyProvider>
        <WaitingItemsProvider enabled><ActionsTab threadId={threadId} isVisible /></WaitingItemsProvider>
      </HotkeyProvider>
    </ToastProvider></MemoryRouter>,
  );
  await settle();
  return view;
}

async function mountTodo(item: WaitingItem, content: Record<string, unknown> = {}) {
  hub.items = [item];
  hub.details.set(item.itemId, actionDetail(item, { options: [], ...content }));
  const view = await mount();
  await click(screen.getByRole('tab', { name: /To-do/ }));
  await open(item.title);
  return view;
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  hub = new FakeHub();
  closed = [];
  closedQueries = [];
  archivedAt = null;
  sessionReads = 0;
  mocks.call = async (route, input) => {
    if (route === 'GET /api/actions') {
      closedQueries.push((input as { query?: unknown }).query);
      return { status: 200, body: structuredClone(closed) };
    }
    if (route === 'GET /api/sessions/:id') {
      sessionReads += 1;
      return { status: 200, body: { session: { id: 7, number: 907, projectId: 1, title: 'Conversation', archivedAt } } };
    }
    return hub.call(route, input);
  };
  mocks.openChat = vi.fn();
  mocks.channel.clear();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 1200, height: 600, top: 0, left: 0 }) as DOMRect);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('saying a to-do is done', () => {
  it('sends the answer of the list once, with the word written, and can be taken back', async () => {
    await mountTodo(todo(1));
    expect(detail()).toHaveTextContent('You can take it back for 5 seconds');
    fireEvent.change(within(detail()).getByRole('textbox', { name: 'A word (optional)' }), { target: { value: 'sent it' } });
    await settle();
    const button = done();
    fireEvent.click(button);
    fireEvent.click(button);
    await settle();
    expect(hub.posts).toHaveLength(1);
    expect(hub.posts[0].answer).toEqual({ action: 'done', comment: 'sent it' });
    await wait(CANCEL_ARM_MS);
    await click(within(detail()).getByRole('button', { name: 'Undo' }));
    expect(hub.cancels).toEqual([hub.posts[0].id]);
    await click(done());
    expect(hub.posts).toHaveLength(2);
  });

  it.each([
    ['done', () => todo(1), 'Mark as done'],
    ['send', () => confirmation(1), 'Send'],
  ])('does not take a second press where the first was for taking back (%s)', async (_name, make, label) => {
    const item = make();
    hub.items = [item];
    hub.details.set(item.itemId, actionDetail(item));
    await mount();
    if (item.kind === 'todo') await click(screen.getByRole('tab', { name: /To-do/ }));
    await open(item.title);
    if (item.kind === 'confirm') await click(within(detail()).getByRole('radio', { name: /Yes 1/ }));
    await click(within(detail()).getByRole('button', { name: label }));
    await wait(200);
    await click(within(detail()).getByRole('button', { name: 'Undo' }));
    expect(hub.cancels).toEqual([]);
    await wait(CANCEL_ARM_MS);
    await click(within(detail()).getByRole('button', { name: 'Undo' }));
    expect(hub.cancels).toEqual([hub.posts[0].id]);
  });

  it('says to press again, not to choose again, when it changed under the finger', async () => {
    const item = todo(1);
    await mountTodo(item);
    fireEvent.pointerDown(done(), { pointerType: 'touch' });
    hub.items = [{ ...item, rev: '2' }];
    hub.details.set('1', actionDetail(hub.items[0], { options: [] }));
    await notify();
    await click(done());
    expect(detail()).toHaveTextContent('Press again');
    expect(detail()).not.toHaveTextContent('Choose again');
  });

  it('keeps the keyboard in the detail when the pressed button gives way, and not on undo', async () => {
    await mountTodo(todo(1));
    const button = done();
    act(() => button.focus());
    await click(button);
    const heading = within(detail()).getByRole('heading', { level: 3 });
    expect(heading).toHaveFocus();
    await wait(CANCEL_ARM_MS);
    const undo = within(detail()).getByRole('button', { name: 'Undo' });
    act(() => undo.focus());
    await click(undo);
    expect(heading).toHaveFocus();
  });

  it('leaves the keyboard where it is when it was not on the button', async () => {
    await mountTodo(todo(1));
    const word = within(detail()).getByRole('textbox', { name: 'A word (optional)' });
    act(() => word.focus());
    await click(done());
    expect(word).toHaveFocus();
  });

  it('keeps the word over the other list and back', async () => {
    await mountTodo(todo(1));
    fireEvent.change(within(detail()).getByRole('textbox', { name: 'A word (optional)' }), { target: { value: 'half' } });
    await click(screen.getByRole('tab', { name: /Confirm/ }));
    await click(screen.getByRole('tab', { name: /To-do/ }));
    await open('Task 1');
    expect(within(detail()).getByRole('textbox', { name: 'A word (optional)' })).toHaveValue('half');
  });

  it('is opened first where it cannot be taken back, and is read once more before it goes', async () => {
    await mountTodo(todo(1, { irreversible: true, openFirst: true }));
    const reads = hub.itemReads;
    await click(done());
    expect(hub.itemReads).toBe(reads + 1);
    expect(hub.posts[0]).toMatchObject({ openedDetail: true });
  });

  it('cannot be done from the row or by a key', async () => {
    hub.items = [todo(1, { irreversible: true, openFirst: true })];
    await mount();
    await click(screen.getByRole('tab', { name: /To-do/ }));
    const row = screen.getByText('Task 1', { selector: '.action-row-title' }).closest('li')!;
    for (const key of ['1', 'Enter']) fireEvent.keyDown(row, { key, ctrlKey: key === 'Enter' });
    await settle();
    expect(within(row).queryByRole('button', { name: /done/i })).toBeNull();
    expect(hub.posts).toEqual([]);
  });

  it('is not sent when the content changes while the button is pressed', async () => {
    const item = todo(1);
    await mountTodo(item);
    const button = done();
    fireEvent.pointerDown(button, { pointerType: 'touch' });
    hub.items = [{ ...item, rev: '2' }];
    hub.details.set('1', actionDetail(hub.items[0], { options: [], detail: 'new steps' }));
    await notify();
    expect(detail()).toHaveTextContent('new steps');
    fireEvent.click(done());
    await settle();
    expect(hub.posts).toEqual([]);
  });

  it('says it was done elsewhere when it closes under the screen', async () => {
    const item = todo(1);
    await mountTodo(item, { state: 'open' });
    hub.items = [];
    hub.unlisted = [{ ...item, open: false }];
    hub.details.set('1', actionDetail(item, { state: 'done' }));
    await notify();
    expect(detail()).toHaveTextContent('Marked done elsewhere');
  });

  it('opens the conversation to ask, and offers none that is archived', async () => {
    await mountTodo(todo(1));
    await click(within(detail()).getByRole('button', { name: 'Ask a question' }));
    expect(mocks.openChat).toHaveBeenCalledWith(1, 7, 'Conversation');
    cleanup();
    archivedAt = '2026-01-02 00:00:00';
    await mountTodo(todo(1));
    expect(within(detail()).queryByRole('button', { name: 'Ask a question' })).toBeNull();
    expect(detail()).toHaveTextContent('The conversation is archived');
  });

  it('does not read the conversation while the tab is not seen, and once when it is again', async () => {
    let width = 1200;
    const watchers = new Set<() => void>();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width, height: 600, top: 0, left: 0 }) as DOMRect);
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly tell: () => void) {}
      observe() { watchers.add(this.tell); }
      disconnect() { watchers.delete(this.tell); }
    });
    const resize = async (next: number) => { act(() => { width = next; for (const watcher of watchers) watcher(); }); await settle(); };
    await mountTodo(todo(1));
    await resize(0);
    const before = sessionReads;
    for (let n = 0; n < 3; n += 1) act(() => { for (const handlers of mocks.channel) handlers.onAgentSessionUpdated?.(7); });
    await wait(5_000);
    expect(sessionReads).toBe(before);
    await resize(1200);
    await wait(MIN_READ_GAP_MS);
    expect(sessionReads).toBe(before + 1);
  });

  it('reads the conversation once for notices that come close together', async () => {
    await mountTodo(todo(1));
    const before = sessionReads;
    for (let n = 0; n < 5; n += 1) act(() => { for (const handlers of mocks.channel) handlers.onAgentSessionUpdated?.(7); });
    await settle();
    expect(sessionReads).toBe(before);
    archivedAt = '2026-01-02 00:00:00';
    await wait(MIN_READ_GAP_MS);
    expect(sessionReads).toBe(before + 1);
    expect(within(detail()).queryByRole('button', { name: 'Ask a question' })).toBeNull();
  });

  it('says it is only recorded where nothing asked', async () => {
    await mountTodo(todo(1, { sessionId: null }));
    expect(detail()).toHaveTextContent('only recorded as done');
    expect(within(detail()).queryByRole('button', { name: 'Ask a question' })).toBeNull();
  });

  it('shows a returned to-do that left the list among the to-dos, with why', async () => {
    hub.held = [{
      id: 'h1', source: 'action', itemId: '9', rev: '1', state: 'returned', title: 'Task 9', remainingMs: 0,
      reasonCode: 'already_answered', reason: null, answer: { action: 'done' },
    }];
    await mount();
    expect(screen.queryByText('Task 9')).toBeNull();
    await click(screen.getByRole('tab', { name: /To-do/ }));
    const row = screen.getByText('Task 9', { selector: '.action-row-title' }).closest('li')!;
    expect(row).toHaveTextContent('marked done elsewhere');
    expect(within(row).queryByRole('button', { name: 'Resend' })).toBeNull();
  });

  it('says there is nothing to do', async () => {
    await mount();
    await click(screen.getByRole('tab', { name: /To-do/ }));
    expect(screen.getByText('Nothing needs your attention')).toBeInTheDocument();
  });
});

describe('the steps', () => {
  const code = 'echo\u200b hi\n\t\tindented  ';
  const content = { detail: `- [ ] write\n- [x] check\n\n\`\`\`sh\n${code}\n\`\`\`\n`, blocks: '- [ ] not a box' };
  const boxes = () => within(detail()).queryAllByRole('checkbox');

  it('copies a block as it was written, and marks what the eye cannot tell beside the button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await mountTodo(todo(1), content);
    expect(detail()).toHaveTextContent('Holds invisible characters');
    await click(within(detail()).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(code);
    expect(screen.getByText('Copied')).toBeInTheDocument();
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it('selects the text and says so where it cannot copy', async () => {
    document.execCommand = vi.fn().mockReturnValue(false);
    await mountTodo(todo(1), { detail: '```\nplain\n```' });
    expect(detail()).not.toHaveTextContent('Holds invisible');
    await click(within(detail()).getByRole('button', { name: 'Copy' }));
    expect(window.getSelection()!.toString().trim()).toBe('plain');
    expect(screen.getByText(/The text is selected/)).toBeInTheDocument();
  });

  it('keeps the ticks in this browser, numbers only, until the content changes', async () => {
    await mountTodo(todo(1), content);
    expect(boxes().map((box) => (box as HTMLInputElement).checked)).toEqual([false, true]);
    expect(boxes()[0]).toHaveAccessibleName('write');
    await click(boxes()[0]);
    expect(JSON.parse(localStorage.getItem(CHECKS_KEY)!).items['action:1']).toEqual({ rev: 1, checked: [0, 1] });
    expect(hub.posts).toEqual([]);
    expect(done()).not.toHaveAttribute('aria-disabled', 'true');
    cleanup();
    await mountTodo(todo(1), content);
    expect(boxes().map((box) => (box as HTMLInputElement).checked)).toEqual([true, true]);
    cleanup();
    await mountTodo(todo(1, { rev: '2' }), content);
    expect(boxes().map((box) => (box as HTMLInputElement).checked)).toEqual([false, true]);
  });

  it('puts a box on each task of a loose and nested list, named by its own words', async () => {
    await mountTodo(todo(1), { detail: '- [ ] first\n\n- [x] second\n  - [ ] under it\n\n1. [ ] numbered' });
    for (const name of ['first', 'second', 'under it', 'numbered']) expect(within(detail()).getByRole('checkbox', { name })).toBeInTheDocument();
    await click(within(detail()).getByRole('checkbox', { name: 'under it' }));
    expect(JSON.parse(localStorage.getItem(CHECKS_KEY)!).items['action:1'].checked).toEqual([1, 2]);
  });

  it('draws no control the text asks for, and loads nothing', async () => {
    await mountTodo(todo(1), { detail: '<input type="checkbox"><button class="md-copy-button">Copy</button>\n\n![x](https://example.com/a.png)\n\n[go](javascript:alert(1))' });
    expect(boxes()).toEqual([]);
    expect(within(detail()).queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(detail().querySelector('img')).toBeNull();
    expect(detail().querySelector('a[href^="javascript"]')).toBeNull();
  });
});

describe('what is over', () => {
  const showClosed = () => click(screen.getByRole('tab', { name: 'Closed' }));

  it('tells each one\'s answer and whether it arrived, and never calls the unknown delivered', async () => {
    closed = [
      closedAction(1),
      closedAction(2, { state: 'answered', deliveredAt: null, deliveryReason: 'in_terminal', answer: { action: 'done', comment: 'ok' } }),
      closedAction(3, { deliveredAt: null, deliveryReason: 'delivery_unknown' }),
      closedAction(4, { deliveredAt: null, deliveryReason: 'some_new_word' }),
      closedAction(5, { state: 'withdrawn', answer: null, deliveredAt: null, withdrawnReason: 'no longer needed' }),
      closedAction(6, { sessionId: null, deliveredAt: null }),
      closedAction(7, { deliveryReason: 'runner_lost' }),
      closedAction(8, { kind: 'confirm', options: [{ id: 'a', label: 'Go on' }], answer: { action: 'choose', optionId: 'a' } }),
    ];
    await mount();
    await showClosed();
    const row = (id: number) => screen.getByText(`Closed ${id}`).closest('li')!;
    expect(row(1)).toHaveTextContent('DoneDelivered');
    expect(row(2)).toHaveTextContent('Waiting: in use in the CLI');
    expect(row(2)).toHaveTextContent('ok');
    expect(row(3)).toHaveTextContent('Could not confirm whether it arrived');
    await click(within(row(3)).getByRole('button', { name: 'Open conversation W-907' }));
    expect(mocks.openChat).toHaveBeenCalledWith(1, 7, 'Conversation');
    expect(row(4)).toHaveTextContent('Not delivered');
    expect(row(5)).toHaveTextContent('Withdrawnno longer needed');
    expect(row(6)).toHaveTextContent('Recorded (no conversation)');
    expect(row(7)).toHaveTextContent('cut off before the work began');
    expect(row(8)).toHaveTextContent('Go on');
    expect(closedQueries).toEqual([{ state: 'closed' }]);
  });

  it('asks for those of the thread when the list is a thread\'s', async () => {
    await mount(1);
    await showClosed();
    expect(closedQueries).toEqual([{ state: 'closed', threadId: '1' }]);
    expect(screen.getByText('No closed confirmations or to-dos')).toBeInTheDocument();
  });

  it('tells only the state where the hub says nothing of the delivery', async () => {
    const { deliveryReason: _gone, ...older } = closedAction(1);
    const { deliveryReason: _also, ...waiting } = closedAction(2, { state: 'answered', deliveredAt: null });
    closed = [older, waiting] as ClosedAction[];
    await mount();
    await showClosed();
    const row = (id: number) => screen.getByText(`Closed ${id}`).closest('li')!;
    expect(row(1)).toHaveTextContent('DoneDone');
    expect(row(1)).not.toHaveTextContent('cut off');
    expect(row(2)).toHaveTextContent('Answered');
    expect(row(2)).not.toHaveTextContent('Delivering');
  });

  it('reads again when told of an action, and keeps a press from landing on the row that came', async () => {
    closed = [closedAction(1, { deliveredAt: null, deliveryReason: 'delivery_unknown' })];
    await mount();
    await showClosed();
    const button = screen.getByRole('button', { name: 'Open conversation W-907' });
    fireEvent.pointerDown(button, { pointerType: 'touch' });
    closed = [closedAction(2, { deliveredAt: null, deliveryReason: 'delivery_unknown' }), ...closed];
    act(() => { for (const handlers of mocks.channel) handlers.onActionUpdated?.({ actionId: 2, threadId: 1 }); });
    await wait(1_500);
    const items = screen.getAllByRole('listitem');
    // Held while pressed: the new one goes under.
    expect(items[0]).toHaveTextContent('Closed 1');
    fireEvent.click(within(items[1]).getByRole('button', { name: 'Open conversation W-907' }));
    expect(mocks.openChat).not.toHaveBeenCalled();
  });
});
