// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { CANCEL_ARM_MS } from './useSendAnswers';
import ActionRow from './ActionRow';
import ActionsTab from './ActionsTab';
import { DRAFTS_KEY, loadDraftsOnOpen } from './answerDrafts';
import { saysNothing } from './draftAnswer';
import { confirmation, FakeHub } from './testing';
import { GATHER_MS, useActionStore, WaitingItemsProvider } from './useWaitingItems';
import { SETTLE_MS } from './detail/useItemDetail';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  call: (() => {}) as unknown as FakeHub['call'],
  readOnly: false,
  channel: new Set<Record<string, ((...args: never[]) => void) | undefined>>(),
  rows: [] as string[],
}));

vi.mock('../../api/contractClient', () => ({ callApiWithStatus: (...args: Parameters<FakeHub['call']>) => mocks.call(...args) }));
vi.mock('../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn() }) }));
vi.mock('../../hooks/useAuthSelf', () => ({
  useIsReadOnly: () => mocks.readOnly,
  useAuthSelf: () => ({ loading: false }),
}));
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
vi.mock('./ActionRow', async (original) => {
  const { default: Row } = await original<typeof import('./ActionRow')>();
  const { Profiler: Counted, memo } = await import('react');
  return {
    default: memo((props: Parameters<typeof ActionRow>[0]) => (
      <Counted id={props.row.key} onRender={() => mocks.rows.push(props.row.key)}><Row {...props} /></Counted>
    )),
  };
});

let hub: FakeHub;
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const notify = async (name = 'onWaitingItemsUpdated', ...args: unknown[]) => {
  act(() => { for (const handlers of mocks.channel) handlers[name]?.(...args as never[]); });
  await wait(GATHER_MS);
};

async function mount(threadId?: number) {
  const view = render(
    <MemoryRouter><HotkeyProvider><WaitingItemsProvider enabled><ActionsTab threadId={threadId} isVisible /></WaitingItemsProvider></HotkeyProvider></MemoryRouter>,
  );
  await settle();
  return view;
}

const row = (title: string) => screen.getByText(title, { selector: '.action-row-title' }).closest('li')!;
const press = async (name: string | RegExp, within_?: HTMLElement) => {
  fireEvent.click((within_ ? within(within_) : screen).getByRole('button', { name }));
  await settle();
};
const choose = (label: string) => press(new RegExp(`${label}$`));
const sendButton = () => screen.getByRole('button', { name: /^Send \d/ });

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  hub = new FakeHub();
  mocks.call = hub.call;
  mocks.readOnly = false;
  mocks.channel.clear();
  mocks.rows = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an item another screen asks for', () => {
  function Ask() {
    const store = useActionStore();
    return <button type="button" onClick={() => store.requestOpen({ source: 'action', id: '5' }, 1)}>ask</button>;
  }
  async function ask(before: () => void) {
    hub.items = [confirmation(1)];
    render(<MemoryRouter><HotkeyProvider><WaitingItemsProvider enabled><Ask /><ActionsTab threadId={1} isVisible /></WaitingItemsProvider></HotkeyProvider></MemoryRouter>);
    await settle();
    before();
    await press('ask');
    await settle();
  }

  it('that is over shows what became of it, asked for as such', async () => {
    function Detail() {
      const store = useActionStore();
      return <button type="button" onClick={() => store.requestDetail({ source: 'action', id: '5' }, 1, 'confirm')}>ask detail</button>;
    }
    hub.items = [confirmation(1)];
    hub.unlisted = [{ ...confirmation(5), open: false }];
    render(<MemoryRouter><HotkeyProvider><WaitingItemsProvider enabled><Detail /><ActionsTab threadId={1} only="confirm" isVisible /></WaitingItemsProvider></HotkeyProvider></MemoryRouter>);
    await settle();
    await press('ask detail');
    await settle();
    expect(screen.getByRole('heading', { name: /Question 5/ })).toBeInTheDocument();
    expect(screen.queryByText('That one is already over.')).toBeNull();
  });

  it('is opened although the list did not hold it yet', async () => {
    await ask(() => { hub.items = [confirmation(1), confirmation(5)]; });
    expect(screen.getByRole('heading', { name: /Question 5/ })).toBeInTheDocument();
    expect(screen.queryByText('That one is already over.')).toBeNull();
  });

  it('is found among the confirmations although the list was left on the to-dos', async () => {
    hub.items = [confirmation(1)];
    render(<MemoryRouter><HotkeyProvider><WaitingItemsProvider enabled><Ask /><ActionsTab threadId={1} isVisible /></WaitingItemsProvider></HotkeyProvider></MemoryRouter>);
    await settle();
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'To-do 0' })); });
    hub.items = [confirmation(1), confirmation(5)];
    await press('ask');
    await settle();
    expect(screen.getByRole('heading', { name: /Question 5/ })).toBeInTheDocument();
    expect(screen.queryByText('That one is already over.')).toBeNull();
  });

  it('is said to be over when it is not there after reading again', async () => {
    await ask(() => {});
    expect(screen.getByText('That one is already over.')).toBeInTheDocument();
  });
});

describe('what is said of an answer', () => {
  function Say() {
    const store = useActionStore();
    return <button type="button" onClick={() => store.announce('recommended', 2, 0)}>say</button>;
  }

  it('is not said by a list that is not on screen', async () => {
    const view = render(<MemoryRouter><HotkeyProvider><WaitingItemsProvider enabled><Say /><ActionsTab isVisible={false} /></WaitingItemsProvider></HotkeyProvider></MemoryRouter>);
    await settle();
    await press('say');
    expect(view.container.querySelector('[aria-live="polite"].sr-only')!.textContent).toBe('');
  });
});

describe('the list', () => {
  it('groups by thread, with sub-threads in their parent and the wiki proposals together', async () => {
    hub.items = [
      confirmation(1),
      confirmation(2, { threadId: 2, thread: { id: 2, title: 'Sub', parent: { id: 1, title: 'Thread one' } } }),
      confirmation(3, { source: 'wiki_proposal', thread: null, threadId: null }),
      confirmation(4, { kind: 'todo', title: 'A to-do' }),
    ];
    await mount();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['#1Thread one2 items', 'Wiki proposals (Project)1 item']);
    expect(row('Question 2')).toHaveTextContent('SubQuestion 2');
    expect(screen.getByRole('tab', { name: 'Confirm 3' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'To-do 1' }));
    // Only its title, which opens the whole of it.
    expect(within(row('A to-do')).getAllByRole('button')).toHaveLength(1);
  });

  it('is narrowed to a thread and its sub-threads', async () => {
    hub.items = [confirmation(1), confirmation(2, { threadId: 9, thread: { id: 9, title: 'Other', parent: null } })];
    await mount(1);
    expect(screen.queryByText('Question 2')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Confirm 1' })).toBeInTheDocument();
  });

  it('offers to open what cannot be answered from the list, and shows its detail in place of the list', async () => {
    hub.items = [confirmation(1, { openFirst: true })];
    await mount();
    expect(screen.queryByRole('button', { name: /Yes 1/ })).toBeNull();
    await press('Open', row('Question 1'));
    expect(screen.getByRole('heading', { level: 3, name: 'Question 1' })).toHaveFocus();
    expect(screen.queryByRole('tab')).toBeNull();
    await press(/Back to the list/);
    expect(row('Question 1')).toHaveFocus();
  });

  it('shows an execution approval as something to open, not to answer from the list', async () => {
    hub.items = [confirmation(1, { source: 'execution_approval', title: 'imported', titleKey: 'execution', openFirst: true, irreversible: true, choices: [] })];
    await mount();
    const title = 'Run approval: imported';
    expect(within(row(title)).getAllByRole('button').map((button) => button.textContent)).toEqual([title, 'Open']);
  });

  it('words the fixed choices and titles in the language of the screen, also after it is switched', async () => {
    hub.items = [confirmation(1, {
      title: 'planning', titleKey: 'plan',
      choices: [{ id: 'done', label: '済み', labelKey: 'done', recommended: false, answer: { action: 'done' } }],
    })];
    await mount();
    await press('Done', row('Plan approval (Planning)'));
    expect(row('Plan approval (Planning)')).toHaveTextContent('Chosen: Done');
    await act(async () => { await i18n.changeLanguage('ja'); });
    const translated = row('計画の承認（計画）');
    expect(within(translated).getByRole('button', { name: '済み' })).toHaveAttribute('aria-pressed', 'true');
    expect(translated).toHaveTextContent('選択: 済み');
  });

  it('words what a returned answer chose in the language of the screen', async () => {
    const answer = { action: 'done' };
    hub.items = [confirmation(1, { choices: [{ id: 'done', label: '済み', labelKey: 'done', recommended: false, answer }] })];
    hub.held = [{ id: 'back', source: 'action', itemId: '1', rev: '1', state: 'returned', title: 'Question 1', remainingMs: 0, reasonCode: 'unreachable', reason: 'x', answer }];
    await mount();
    expect(row('Question 1')).toHaveTextContent('(you chose: Done)');
  });

  it('counts a closed group and its chosen rows', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await choose('Yes 1');
    const head = screen.getByRole('button', { name: /Thread one/ });
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(head).toHaveTextContent('2 items1 chosen');
  });

  it('says nothing for 0.3 seconds, then shows the shape, then why, with a way to try again', async () => {
    mocks.call = () => new Promise(() => {});
    await mount();
    expect(screen.queryByRole('status')).toBeNull();
    await wait(300);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    await wait(10_000);
    expect(screen.getByRole('alert')).toHaveTextContent('The hub has not answered');
    mocks.call = hub.call;
    await press('Try again');
    expect(screen.getByText('Nothing needs your attention')).toBeInTheDocument();
  });

  it('does not say there is nothing while a source cannot be read', async () => {
    hub.unavailable = ['wiki_proposal'];
    await mount();
    expect(screen.queryByText('Nothing needs your attention')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Confirm' })).toBeInTheDocument();
    expect(screen.getByText('Could not be read: wiki proposals')).toBeInTheDocument();
  });

  it('keeps what it shows when it cannot be read again, and says it may be old', async () => {
    hub.items = [confirmation(1)];
    await mount();
    hub.listFails = true;
    await notify();
    expect(row('Question 1')).toBeInTheDocument();
    expect(screen.getByText('Could not read again. The list shown may be old.')).toBeInTheDocument();
  });

  it('catches up when the connection is back, and reads little for many notices', async () => {
    await mount();
    hub.items = [confirmation(1)];
    act(() => { for (const handlers of mocks.channel) handlers.onConnected?.(); });
    await settle();
    expect(row('Question 1')).toBeInTheDocument();
    const before = hub.reads;
    act(() => { for (let i = 0; i < 20; i += 1) for (const handlers of mocks.channel) handlers.onWaitingItemsUpdated?.(); });
    await wait(GATHER_MS);
    expect(hub.reads - before).toBe(1);
  });

  it('asks for nothing on a read-only device', async () => {
    mocks.readOnly = true;
    await mount();
    expect(hub.reads).toBe(0);
    expect(screen.queryByRole('tab')).toBeNull();
  });
});

describe('answering', () => {
  it('sends only what was chosen, when told to, once however often it is pressed', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    await choose('Yes 1');
    expect(hub.posts).toEqual([]);
    expect(screen.getByText('1 chosen', { selector: '.action-bar-count' })).toBeInTheDocument();
    const send = sendButton();
    fireEvent.click(send);
    fireEvent.click(send);
    await settle();
    expect(hub.posts).toHaveLength(1);
    expect(hub.posts[0]).toMatchObject({ itemId: '1', rev: '1', answer: { action: 'choose', optionId: 'yes' } });
    expect(row('Question 1')).toHaveTextContent('Sending in 5s');
    expect(screen.getByRole('button', { name: 'Undo 1' })).toBeInTheDocument();
  });

  it('takes a second press of the chosen one as choosing nothing', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    await choose('Yes 1');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('takes an answer back to chosen, and sends it anew under another ID', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    await wait(CANCEL_ARM_MS);
    await press('Undo', row('Question 1'));
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'true');
    await press('Send 1');
    expect(hub.posts[1].id).not.toBe(hub.posts[0].id);
  });

  it('says it was sent when it is too late to take it back', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    hub.held[0].state = 'sending';
    await press('Undo 1');
    expect(row('Question 1')).toHaveTextContent('Already sent');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('sends again with the same ID after a reply that did not come', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    hub.lose = 'before';
    await mount();
    await choose('Yes 1');
    await choose('Yes 2');
    await press('Send 2');
    // The rest is not tried once the hub cannot be reached.
    expect(hub.posts).toHaveLength(1);
    expect(row('Question 1')).toHaveTextContent('Could not send');
    expect(row('Question 2')).toHaveTextContent('Could not send');
    hub.lose = null;
    await press('Send 2');
    expect(hub.posts[1].id).toBe(hub.posts[0].id);
  });

  it('shows the answer that waits when another was chosen after a lost reply', async () => {
    hub.items = [confirmation(1)];
    hub.lose = 'after';
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    hub.lose = null;
    await choose('No 1');
    await press('Send 1');
    expect(hub.posts[1].id).not.toBe(hub.posts[0].id);
    expect(row('Question 1')).toHaveTextContent('Previous answer:');
    await wait(CANCEL_ARM_MS);
    await press('Undo', row('Question 1'));
    expect(screen.getByRole('button', { name: /No 1$/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('goes on after a refused one, and tells the refused rows why', async () => {
    hub.items = Array.from({ length: 8 }, (_, index) => confirmation(index + 1));
    hub.refuse.set('2', { status: 400, code: 'first' });
    hub.refuse.set('5', { status: 404, code: 'second' });
    await mount();
    for (let id = 1; id <= 8; id += 1) await choose(`Yes ${id}`);
    await press('Send 8');
    expect(screen.getAllByText(/^Sending in/)).toHaveLength(6);
    expect(row('Question 2')).toHaveTextContent('Could not send: first');
    expect(screen.getByText('Sending 6 answers. Not sent: 2')).toBeInTheDocument();
  });

  it('counts only what can still be taken back', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    await wait(3000);
    await choose('Yes 2');
    await press('Send 1');
    expect(screen.getByRole('button', { name: 'Undo 2' })).toBeInTheDocument();
    await wait(2500);
    expect(screen.getByRole('button', { name: 'Undo 1' })).toBeInTheDocument();
    expect(row('Question 1')).toHaveTextContent('Sending…');
  });

  it('does not send a choice made on other content', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    hub.items = [confirmation(1, { rev: '2' })];
    await notify();
    expect(row('Question 1')).toHaveTextContent('It changed after you chose');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps what was chosen over a reload', async () => {
    hub.items = [confirmation(1)];
    const first = await mount();
    await choose('Yes 1');
    first.unmount();
    await mount();
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('counts down from what the hub says is left, whatever the clock of the device says', async () => {
    hub.items = [confirmation(1)];
    hub.held = [{ id: 'h', source: 'action', itemId: '1', rev: '1', state: 'held', title: 'Question 1', remainingMs: 2400, reasonCode: null, reason: null, answer: null }];
    vi.setSystemTime(new Date('2001-01-01'));
    await mount();
    expect(row('Question 1')).toHaveTextContent('Sending in 3s');
    await wait(1500);
    expect(row('Question 1')).toHaveTextContent('Sending in 1s');
  });

  it('never shows more seconds than are held, whatever fractions the timer has', async () => {
    let now = 0.1;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    hub.items = [confirmation(1)];
    await mount();
    // (0.1 + 5000) - 0.1 is a hair over 5000.
    now = 0.1;
    await choose('Yes 1');
    await press('Send 1');
    expect(row('Question 1')).toHaveTextContent('Sending in 5s');
  });

  it('drops a choice answered elsewhere and says so once', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await choose('Yes 1');
    hub.items = [confirmation(2)];
    await notify();
    expect(screen.getByText('1 item you had chosen for was answered elsewhere.')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(DRAFTS_KEY)!).items).toEqual({});
    await press('Close');
    await notify();
    expect(screen.queryByText(/answered elsewhere\./)).toBeNull();
  });

  it('says nothing of an answer of its own that was given', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    hub.send();
    await notify();
    expect(screen.queryByText(/answered elsewhere/)).toBeNull();
    expect(screen.getByText('Nothing needs your attention')).toBeInTheDocument();
  });

  it('keeps the choice of an item whose source cannot be read', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    hub.items = [];
    hub.unavailable = ['action'];
    await notify();
    expect(Object.keys(JSON.parse(localStorage.getItem(DRAFTS_KEY)!).items)).toEqual(['action:1']);
  });

  it('keeps every place while something is chosen, with new rows below', async () => {
    hub.items = [confirmation(1), confirmation(2), confirmation(3)];
    await mount();
    await choose('Yes 2');
    hub.items = [confirmation(2), confirmation(3), confirmation(4)];
    await notify();
    const titles = () => [...document.querySelectorAll('.action-row-title')].map((e) => e.textContent);
    expect(titles()).toEqual(['Question 1', 'Question 2', 'Question 3', 'Question 4']);
    expect(row('Question 1')).toHaveTextContent('Answered');
    expect(screen.getByRole('button', { name: /Yes 2$/ })).toHaveAttribute('aria-pressed', 'true');
    await choose('Yes 2');
    expect(titles()).toEqual(['Question 2', 'Question 3', 'Question 4']);
  });

  it('keeps every place while a finger presses the list', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    const second = screen.getByRole('button', { name: /Yes 2$/ });
    fireEvent.pointerDown(second, { pointerType: 'touch' });
    hub.items = [confirmation(2)];
    await notify();
    expect(row('Question 1')).toHaveTextContent('Answered');
    fireEvent.pointerUp(second, { pointerType: 'touch' });
    await wait(300);
    expect(screen.queryByText('Question 1')).toBeNull();
  });

  it('shows why an answer came back, with what was chosen, and sends it again or puts it away', async () => {
    hub.items = [confirmation(1)];
    const back = { id: 'back', source: 'action' as const, itemId: '1', rev: '1', state: 'returned' as const, title: 'Question 1', remainingMs: 0, reasonCode: 'unreachable', reason: 'x', answer: { optionId: 'no', action: 'choose' } };
    hub.held = [back, { ...back, id: 'orphan', itemId: '7', title: 'Gone question' }];
    await mount();
    expect(row('Question 1')).toHaveTextContent('Came back: the machine of the conversation could not be reached (you chose: No 1)');
    expect(row('Gone question')).toHaveTextContent('cannot be shown');
    await press('Dismiss', row('Gone question'));
    await press('Resend', row('Question 1'));
    expect(hub.posts).toMatchObject([{ itemId: '1', answer: { action: 'choose', optionId: 'no' } }]);
    expect(hub.posts[0].id).not.toBe('back');
    expect(row('Question 1')).toHaveTextContent('Sending in 5s');
  });

  const returnedFor = (id: string, over: object = {}) => ({
    id, source: 'action' as const, itemId: '1', rev: '1', state: 'returned' as const, title: 'Question 1', remainingMs: 0,
    reasonCode: 'unreachable', reason: 'x', answer: { action: 'choose', optionId: 'no' }, ...over,
  });

  it('offers to send again only an answer that one of the choices sends', async () => {
    hub.items = [confirmation(1, { commentable: null })];
    hub.held = [returnedFor('back', { answer: { action: 'comment', comment: 'written elsewhere' } })];
    await mount();
    expect(screen.getByRole('button', { name: 'Resend' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toBeInTheDocument();
  });

  it('forgets the choice of a returned answer that was put away elsewhere', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    const { id } = hub.held[0];
    hub.held = [returnedFor(id)];
    await notify();
    hub.held = [];
    await notify('onHeldAnswerUpdated', { id, state: 'closed' });
    // Not chosen again by itself: the next "send" must not give what somebody put away.
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'false');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows why an answer came back, also over what a too late undo said, and tells it aloud', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    const { id } = hub.held[0];
    hub.held[0].state = 'sending';
    await press('Undo 1');
    expect(screen.getByText('Could not undo 1')).toBeInTheDocument();
    hub.held = [returnedFor(id, { answer: { action: 'choose', optionId: 'yes' } })];
    await notify();
    expect(row('Question 1')).toHaveTextContent('Came back:');
    expect(screen.getByText('1 answer came back')).toBeInTheDocument();
  });

  it('does not count an answer the hub had already given back as being sent', async () => {
    hub.items = [confirmation(1)];
    hub.lose = 'after';
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    hub.lose = null;
    hub.held = [returnedFor(hub.posts[0].id, { answer: { action: 'choose', optionId: 'yes' } })];
    await press('Send 1');
    expect(screen.getByText('Sending 0 answers. Not sent: 1')).toBeInTheDocument();
  });

  it('goes on without a browser that saves, and says so once', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await choose('Yes 1');
    expect(screen.getByText(/will not survive a reload/)).toBeInTheDocument();
    await press('Send 1');
    expect(hub.posts).toHaveLength(1);
  });

  it('redraws only the row that was chosen in, among 200', async () => {
    hub.items = Array.from({ length: 200 }, (_, index) => {
      const thread = (index % 40) + 1;
      return confirmation(index + 1, { threadId: thread, thread: { id: thread, title: `Thread ${thread}`, parent: null } });
    });
    await mount();
    // By text: asking by role among 400 buttons takes seconds.
    const pick = async (label: string) => {
      fireEvent.click(screen.getByText(label).closest('button')!);
      await settle();
    };
    await pick('Yes 1');
    mocks.rows = [];
    await pick('Yes 2');
    expect([...new Set(mocks.rows)]).toEqual(['action:2']);
  }, 30_000);
});

type Way = 'mouse' | 'touch' | 'key';

/** The beginning of a press, and its end with the click in a task of its own, as a finger's comes. */
function press_(way: Way, element: () => HTMLElement) {
  const pressed = element();
  // A key goes to what has the focus, and that holds the list too.
  if (way === 'key') act(() => pressed.focus());
  if (way === 'key') fireEvent.keyDown(pressed, { key: ' ' });
  else fireEvent.pointerDown(pressed, { pointerType: way });
  return async () => {
    if (way === 'key') fireEvent.keyUp(pressed, { key: ' ' });
    else fireEvent.pointerUp(pressed, { pointerType: way });
    await wait(1);
    fireEvent.click(element());
    await settle();
  };
}

const button = (name: RegExp | string) => () => screen.getByRole('button', { name });
const CHANGED = 'It changed. Choose again.';

it('goes on checking a press while another key or finger is lifted', async () => {
  hub.items = [confirmation(1)];
  await mount();
  const release = press_('key', button(/Yes 1$/));
  fireEvent.keyUp(document.body, { key: 'Shift' });
  fireEvent.pointerUp(document.body, { pointerId: 9 });
  await wait(400);
  hub.items = [confirmation(1, { rev: '2', title: 'Question 1' })];
  await notify();
  await release();
  expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'false');
});

describe.each<Way>(['mouse', 'touch', 'key'])('pressing with a %s', (way) => {
  it('keeps the places until the click has come', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    const release = press_(way, button(/Yes 2$/));
    hub.items = [confirmation(2)];
    await notify();
    await release();
    expect(screen.getByRole('button', { name: /Yes 2$/ })).toHaveAttribute('aria-pressed', 'true');
    expect(row('Question 1')).toHaveTextContent('Answered');
  });

  it('chooses nothing that was not there when the press began, and says so', async () => {
    hub.items = [confirmation(1)];
    await mount();
    const release = press_(way, button(/Yes 1$/));
    hub.items = [confirmation(1, { rev: '2', title: 'Question 1' })];
    await notify();
    await release();
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'false');
    expect(row('Question 1')).toHaveTextContent(CHANGED);
    // Read now, it is chosen.
    await choose('Yes 1');
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'true');
    expect(row('Question 1')).not.toHaveTextContent(CHANGED);
  });

  it('keeps the notices of the list out of the way of the rows', async () => {
    hub.items = [confirmation(1)];
    await mount();
    hub.listFails = true;
    await notify();
    const notice = screen.getByText('Could not read again. The list shown may be old.');
    // After the list, so that nothing of it is pushed down.
    expect(document.querySelector('.actions-scroll')!.compareDocumentPosition(notice)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('sends what was chosen when the press on "send" began, and no more', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await choose('Yes 1');
    await choose('Yes 2');
    // The second is not listed for a while: a cut list keeps what was chosen for it.
    const both = hub.items;
    hub.items = [both[0]];
    hub.total = 2;
    await notify();
    // The bar's button is the same one whatever it counts.
    const release = press_(way, button(/^Send \d$/));
    hub.items = both;
    hub.total = null;
    await notify();
    await release();
    expect(hub.posts.map((post) => post.itemId)).toEqual(['1']);
  });
});

describe('a press whose row changed', () => {
  it.each([
    ['open', /^Open$/],
    ['send again', /^Resend$/],
    ['put away', /^Dismiss$/],
  ])('does not %s', async (kind, name) => {
    const changed = (rev: string) => confirmation(1, { rev, openFirst: kind === 'open' });
    const back = (id: string) => ({
      id, source: 'action' as const, itemId: '1', rev: '1', state: 'returned' as const, title: 'Question 1', remainingMs: 0,
      reasonCode: 'unreachable', reason: 'x', answer: { action: 'choose', optionId: 'no' },
    });
    hub.items = [changed('1')];
    if (kind !== 'open') hub.held = [back('first')];
    await mount();
    const release = press_('touch', button(name));
    // Another answer came back, or another content is asked.
    if (kind === 'open') hub.items = [changed('2')];
    else hub.held = [back('second')];
    await notify();
    await release();
    expect(row('Question 1')).toHaveTextContent(CHANGED);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hub.posts).toEqual([]);
    expect(hub.cancels).toEqual([]);
    expect(hub.held).toHaveLength(kind === 'open' ? 0 : 1);
  });
});

describe('taking back while the reply to the send is on its way', () => {
  async function sendAndWait() {
    hub.items = [confirmation(1)];
    let reply = () => {};
    hub.replyGate = new Promise<void>((resolve) => { reply = resolve; });
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    await notify();
    return reply;
  }

  it.each([['row', 'Undo'], ['bar', 'Undo 1']])('takes it back from the %s, and the late reply does not bring it back', async (_where, name) => {
    const reply = await sendAndWait();
    await wait(CANCEL_ARM_MS);
    await press(name);
    expect(hub.cancels).toHaveLength(1);
    await act(async () => { reply(); });
    await settle();
    await notify();
    expect(screen.queryByText(/^Sending in/)).toBeNull();
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Could not send')).toBeNull();
    hub.replyGate = null;
    await press('Send 1');
    expect(hub.posts[1].id).not.toBe(hub.posts[0].id);
  });

  it('asks again after the reply when the hub did not have the answer yet', async () => {
    const reply = await sendAndWait();
    hub.cancelUnknownOnce = true;
    await press('Undo 1');
    await act(async () => { reply(); });
    await settle();
    expect(hub.cancels).toHaveLength(2);
    expect(hub.held).toEqual([]);
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('a press that was let go outside', () => {
  it.each(['pointer', 'key'])('is forgotten, so that a click without one is taken (%s)', async (way) => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    const pressed = screen.getByRole('button', { name: /Yes 1$/ });
    if (way === 'key') {
      fireEvent.keyDown(pressed, { key: ' ' });
      fireEvent.keyUp(document.body, { key: ' ' });
    } else {
      fireEvent.pointerDown(pressed, { pointerType: 'touch' });
      fireEvent.pointerUp(document.body, { pointerType: 'touch' });
    }
    await wait(400);
    // As a screen reader activates it.
    await choose('Yes 2');
    expect(screen.getByRole('button', { name: /Yes 2$/ })).toHaveAttribute('aria-pressed', 'true');
    expect(row('Question 2')).not.toHaveTextContent(CHANGED);
  });
});

describe('an undo whose reply is lost', () => {
  it('leaves no failure once the list shows that it was done', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    mocks.call = async (route, input) => {
      const reply = await hub.call(route, input);
      if (route === 'POST /api/held-answers/:id/cancel') throw new TypeError('network');
      return reply;
    };
    await press('Undo 1');
    await notify();
    expect(hub.held).toEqual([]);
    expect(row('Question 1')).not.toHaveTextContent('Could not undo');
    expect(screen.getByRole('button', { name: /Yes 1$/ })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('answers that wait their turn', () => {
  async function sendThree() {
    hub.items = [confirmation(1), confirmation(2), confirmation(3)];
    let reply = () => {};
    hub.replyGate = new Promise<void>((resolve) => { reply = resolve; });
    await mount();
    for (const id of [1, 2, 3]) await choose(`Yes ${id}`);
    await press('Send 3');
    return async () => {
      hub.replyGate = null;
      await act(async () => { reply(); });
      await settle();
    };
  }

  it('says so in their rows, and counts them among what can be taken back', async () => {
    await sendThree();
    for (const id of [1, 2, 3]) expect(row(`Question ${id}`)).toHaveTextContent('Waiting to be sent');
    expect(screen.getByRole('button', { name: 'Undo 3' })).toBeInTheDocument();
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('takes one out of the line from its row: it is never sent', async () => {
    const reply = await sendThree();
    await wait(CANCEL_ARM_MS);
    await press('Undo', row('Question 2'));
    expect(screen.getByRole('button', { name: /Yes 2$/ })).toHaveAttribute('aria-pressed', 'true');
    await reply();
    expect(hub.posts.map((post) => post.itemId)).toEqual(['1', '3']);
    expect(screen.getByText('Sending 2 answers')).toBeInTheDocument();
  });

  it('takes one back from the hub when an earlier send of it, whose reply was lost, may have come there', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await choose('Yes 2');
    hub.lose = 'after';
    hub.listFails = true;
    await press('Send 1');
    hub.lose = null;
    await choose('Yes 1');
    hub.replyGate = new Promise<void>(() => {});
    await press('Send 2');
    expect(hub.held.map((held) => held.itemId)).toEqual(['2', '1']);
    await wait(CANCEL_ARM_MS);
    await press('Undo', row('Question 2'));
    expect(hub.cancels).toEqual([hub.posts[0].id]);
    expect(hub.held.map((held) => held.itemId)).toEqual(['1']);
  });

  it('only leaves the line when the hub never had what an earlier send lost', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await choose('Yes 2');
    hub.lose = 'before';
    await press('Send 1');
    hub.lose = null;
    await choose('Yes 1');
    hub.replyGate = new Promise<void>(() => {});
    await press('Send 2');
    await wait(CANCEL_ARM_MS);
    await press('Undo', row('Question 2'));
    expect(row('Question 2')).not.toHaveTextContent('Waiting to be sent');
    expect(row('Question 2')).not.toHaveTextContent('No such held answer');
    expect(hub.held.map((held) => held.itemId)).toEqual(['1']);
  });

  it('takes all of them back from the bar, the one that has gone out too', async () => {
    const reply = await sendThree();
    await press('Undo 3');
    expect(hub.cancels).toEqual([hub.posts[0].id]);
    await reply();
    expect(hub.posts).toHaveLength(1);
    expect(hub.held).toEqual([]);
    expect(screen.queryByText('Waiting to be sent')).toBeNull();
    for (const id of [1, 2, 3]) expect(screen.getByRole('button', { name: new RegExp(`Yes ${id}$`) })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Send 3' })).not.toHaveAttribute('aria-disabled');
  });

  it('keeps the row\'s undo the same button when the hub shows the answer during a press', async () => {
    const reply = await sendThree();
    await wait(CANCEL_ARM_MS);
    const release = press_('touch', () => within(row('Question 1')).getByRole('button', { name: 'Undo' }));
    await notify();
    expect(row('Question 1')).toHaveTextContent('Sending in');
    await release();
    expect(hub.cancels).toEqual([hub.posts[0].id]);
    await reply();
  });
});

describe('why it came back, and what failed', () => {
  it('shows the reason and the choice over an undo that had failed', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    await press('Send 1');
    const { id } = hub.held[0];
    mocks.call = async (route, input) => {
      if (route === 'POST /api/held-answers/:id/cancel') throw new TypeError('network');
      return hub.call(route, input);
    };
    await press('Undo 1');
    expect(row('Question 1')).toHaveTextContent('Could not undo');
    hub.held = [{ ...hub.held[0], id, state: 'returned', reasonCode: 'unreachable', answer: { action: 'choose', optionId: 'yes' } }];
    await notify();
    expect(row('Question 1')).toHaveTextContent('Came back: the machine of the conversation could not be reached (you chose: Yes 1)');
    expect(row('Question 1')).not.toHaveTextContent('Could not undo');
    // A failure of what is done with the returned answer stands beside why it came back.
    mocks.call = async (route, input) => {
      if (route === 'POST /api/held-answers/:id/dismiss') throw new TypeError('network');
      return hub.call(route, input);
    };
    await press('Dismiss');
    expect(row('Question 1')).toHaveTextContent('Came back:');
    expect(row('Question 1')).toHaveTextContent('Could not send');
  });
});

describe('the notice of what could not be read, above the list', () => {
  const notice = () => screen.queryByText('Could not be read: wiki proposals');

  it('waits while the list is touched at its top, where it would push the rows', async () => {
    hub.items = [confirmation(1)];
    await mount();
    const list = document.querySelector('.actions-scroll')!;
    // Touched: the keyboard is in the list.
    const title = screen.getByRole('button', { name: 'Question 1' });
    act(() => title.focus());
    hub.unavailable = ['wiki_proposal'];
    await notify();
    expect(notice()).toBeNull();
    act(() => title.blur());
    await settle();
    expect(notice()).toBeInTheDocument();
  });

  it('scrolls the list by its height where that keeps the rows in place', async () => {
    hub.items = [confirmation(1)];
    await mount();
    const list = document.querySelector('.actions-scroll')!;
    let top = 200;
    Object.defineProperty(list, 'scrollTop', { get: () => top, set: (value: number) => { top = value; } });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height(this: HTMLElement) {
      return this.classList.contains('action-unavailable') && this.childElementCount > 0 ? 78 : 0;
    });
    fireEvent.pointerEnter(list, { pointerType: 'mouse' });
    hub.unavailable = ['wiki_proposal'];
    await notify();
    expect(notice()).toBeInTheDocument();
    expect(top).toBe(278);
    hub.unavailable = [];
    await notify();
    expect(notice()).toBeNull();
    expect(top).toBe(200);
  });
});

describe('a notice that gets shorter than the list can make up for', () => {
  it('keeps the rest as room while the list is touched', async () => {
    hub.items = [confirmation(1)];
    hub.unavailable = ['wiki_proposal', 'session_request'];
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function height(this: HTMLElement) {
      if (!this.classList.contains('action-unavailable')) return 0;
      const own = (this.textContent ?? '').includes('questions') ? 60 : this.childElementCount > 0 ? 40 : 0;
      return Math.max(own, parseFloat(this.style.minHeight) || 0);
    });
    await mount();
    const list = document.querySelector('.actions-scroll')!;
    const notice = document.querySelector<HTMLElement>('.action-unavailable')!;
    let top = 5;
    Object.defineProperty(list, 'scrollTop', { get: () => top, set: (value: number) => { top = value; } });
    const title = screen.getByRole('button', { name: 'Question 1' });
    act(() => title.focus());
    hub.unavailable = ['wiki_proposal'];
    await notify();
    // Shorter by 20, of which the list could be scrolled by 5.
    expect(top).toBe(0);
    expect(notice.style.minHeight).toBe('55px');
    act(() => title.blur());
    await settle();
    expect(notice.style.minHeight).toBe('');
  });
});

describe('reading the whole of a row', () => {
  it('opens from the title of any row, with all choices and what came back', async () => {
    hub.items = [confirmation(1)];
    hub.held = [{ id: 'b', source: 'action', itemId: '1', rev: '1', state: 'returned', title: 'Question 1', remainingMs: 0, reasonCode: 'unreachable', reason: 'x', answer: { action: 'choose', optionId: 'no' } }];
    await mount();
    await press('Question 1');
    await wait(SETTLE_MS);
    const detail = screen.getByRole('region', { name: 'Detail' });
    expect(within(detail).getByRole('radio', { name: /Yes 1/ })).toBeInTheDocument();
    expect(detail).toHaveTextContent('(you chose: No 1)');
  });
});

describe('an answer that came back for what is no longer listed', () => {
  it('is titled in the screen\'s language, as the hub tells of the closed item', async () => {
    hub.unlisted = [confirmation(1, { source: 'run_decision', title: 'planning', titleKey: 'plan', open: false, choices: [] })];
    hub.held = [{ id: 'b', source: 'run_decision', itemId: '1', rev: '1', state: 'returned', title: 'planning', remainingMs: 0, reasonCode: 'already_answered', reason: 'x', answer: { action: 'approve' } }];
    await mount();
    expect(screen.getByText('Plan approval (Planning)', { selector: '.action-row-title' })).toBeInTheDocument();
  });
});

describe('what the list and the sender know of the sources', () => {
  it('nowhere depends on where an item is kept', () => {
    for (const file of ['ActionRow.tsx', 'ActionGroup.tsx', 'SendBar.tsx', 'useSendAnswers.ts', 'answerDrafts.ts', 'ActionsTab.tsx', 'actionStore.ts']) {
      expect(readFileSync(join(__dirname, file), 'utf8'), file).not.toMatch(/['"](action|session_request|wiki_proposal)['"]/);
    }
  });
});

const focusRow = (title: string) => act(() => { row(title).focus(); });
const key = async (name: string, over: object = {}) => {
  fireEvent.keyDown(document.activeElement!, { key: name, ...over });
  await settle();
};
const field = (title: string) => screen.getByRole('textbox', { name: `Note for “${title}”` }) as HTMLTextAreaElement;
const type = (title: string, text: string) => fireEvent.change(field(title), { target: { value: text } });
const chosen = () => [...document.querySelectorAll('.choice-button[aria-pressed="true"]')].map((button) => button.textContent);

describe('the keyboard', () => {
  it('answers five and sends them without a mouse, staying on the row that was answered', async () => {
    hub.items = [1, 2, 3, 4, 5].map((id) => confirmation(id));
    await mount();
    expect(row('Question 1')).toHaveAttribute('tabindex', '0');
    expect(row('Question 2')).toHaveAttribute('tabindex', '-1');
    focusRow('Question 1');
    for (let id = 1; id <= 5; id += 1) {
      await key(id % 2 ? '1' : '2');
      expect(row(`Question ${id}`)).toHaveFocus();
      if (id < 5) await key('ArrowDown');
    }
    expect(hub.posts).toEqual([]);
    await key('Enter', { ctrlKey: true });
    await key('Enter', { metaKey: true });
    expect(hub.posts.map((post) => post.answer.optionId)).toEqual(['yes', 'no', 'yes', 'no', 'yes']);
    expect(row('Question 5')).toHaveTextContent('Sending in 5s');
    await press('Undo 5');
    expect(chosen()).toHaveLength(5);
  });

  it('takes a choice away with a second press, and nothing from a held key or a number past the choices', async () => {
    hub.items = [confirmation(1)];
    await mount();
    focusRow('Question 1');
    await key('1');
    await key('1', { repeat: true });
    expect(chosen()).toEqual(['RecommendedYes 1']);
    await key('3');
    expect(chosen()).toEqual(['RecommendedYes 1']);
    await key('1');
    expect(chosen()).toEqual([]);
  });

  it('skips closed groups', async () => {
    hub.items = [
      confirmation(1),
      confirmation(2, { thread: { id: 2, title: 'Two', parent: null }, threadId: 2 }),
      confirmation(3, { thread: { id: 3, title: 'Three', parent: null }, threadId: 3 }),
    ];
    await mount();
    fireEvent.click(screen.getByRole('button', { name: /Two/ }));
    focusRow('Question 1');
    await key('ArrowDown');
    expect(row('Question 3')).toHaveFocus();
    await key('ArrowUp');
    expect(row('Question 1')).toHaveFocus();
  });

  it('leaves the keys to the input method and to a dialog', async () => {
    hub.items = [confirmation(1)];
    await mount();
    focusRow('Question 1');
    await key('1', { isComposing: true });
    await key('Enter', { keyCode: 229 });
    expect(chosen()).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Detail' })).toBeNull();
    const dialog = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'overlay-backdrop' }));
    await key('1');
    expect(chosen()).toEqual([]);
    dialog.remove();
    await key('Enter');
    expect(screen.getByRole('heading', { level: 3, name: 'Question 1' })).toHaveFocus();
  });

  it('says to open a row that cannot be answered from the list', async () => {
    hub.items = [confirmation(1, { openFirst: true, irreversible: true })];
    await mount();
    focusRow('Question 1');
    await key('1');
    expect(row('Question 1')).toHaveTextContent('Open it to answer');
    expect(screen.getAllByText('Open it to answer').length).toBeGreaterThan(1);
    expect(localStorage.getItem(DRAFTS_KEY)).toBeNull();
    act(() => { row('Question 1').blur(); });
    expect(row('Question 1')).not.toHaveTextContent('Open it to answer');
  });

  it('does not send a choice whose item changed after the key', async () => {
    hub.items = [confirmation(1)];
    await mount();
    focusRow('Question 1');
    await key('1');
    hub.items = [confirmation(1, { rev: '2' })];
    await notify();
    expect(row('Question 1')).toHaveTextContent('It changed after you chose');
    await key('Enter', { ctrlKey: true });
    expect(hub.posts).toEqual([]);
  });

  it('redraws the two rows concerned when moving among 200', async () => {
    hub.items = Array.from({ length: 200 }, (_, index) => confirmation(index + 1));
    await mount();
    const rows = document.querySelectorAll<HTMLElement>('li[data-row]');
    act(() => { rows[0].focus(); });
    mocks.rows = [];
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    expect(rows[1]).toHaveFocus();
    expect([...new Set(mocks.rows)].sort()).toEqual([rows[0].dataset.row, rows[1].dataset.row].sort());
  }, 30_000);
});

describe('a note', () => {
  it('is written after N, keeps the keys to itself, and stays when left with Escape', async () => {
    hub.items = [confirmation(1)];
    await mount();
    focusRow('Question 1');
    await key('n');
    expect(field('Question 1')).toHaveFocus();
    expect(field('Question 1')).toHaveAttribute('maxlength', '10000');
    type('Question 1', 'because');
    await key('1');
    await key('Enter', { ctrlKey: true });
    expect(chosen()).toEqual([]);
    expect(hub.posts).toEqual([]);
    await key('Escape');
    expect(row('Question 1')).toHaveFocus();
    expect(field('Question 1')).toHaveValue('because');
    await key('n');
    expect(field('Question 1')).toHaveFocus();
  });

  it('closes an empty field with Escape', async () => {
    hub.items = [confirmation(1)];
    await mount();
    focusRow('Question 1');
    await key('n');
    await key('Escape');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('is sent by itself, and counted as chosen before that', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await press('Add a note to “Question 1”');
    type('Question 1', 'something else');
    expect(row('Question 1')).toHaveTextContent('The note is sent without a choice');
    await press('Send 1');
    expect(hub.posts[0].answer).toEqual({ action: 'comment', comment: 'something else' });
    expect(field('Question 1')).toHaveAttribute('readonly');
    await press('Undo 1');
    expect(field('Question 1')).toHaveValue('something else');
  });

  it('goes with the choice, stays when the choice is taken away, and survives a reload', async () => {
    hub.items = [confirmation(1)];
    const first = await mount();
    await choose('Yes 1');
    await press('Add a note to “Question 1”');
    type('Question 1', 'and this');
    await choose('Yes 1');
    await choose('No 1');
    first.unmount();
    await mount();
    expect(field('Question 1')).toHaveValue('and this');
    await press('Send 1');
    expect(hub.posts[0].answer).toEqual({ action: 'choose', optionId: 'no', comment: 'and this' });
  });

  it('cannot be written where the item takes none', async () => {
    hub.items = [confirmation(1, { commentable: null })];
    await mount();
    focusRow('Question 1');
    await key('n');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Add a note/ })).toBeNull();
  });

  it('keeps its field and caret over a new read, also while a conversion is going on', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await press('Add a note to “Question 1”');
    const before = field('Question 1');
    act(() => { before.focus(); });
    fireEvent.compositionStart(before);
    type('Question 1', 'にほん');
    before.setSelectionRange(1, 1);
    hub.items = [confirmation(1, { rev: '2' }), confirmation(2)];
    await notify();
    expect(field('Question 1')).toBe(before);
    expect(before).toHaveFocus();
    expect(before.value).toBe('にほん');
    expect(before.selectionStart).toBe(1);
    // Begun on what it said before: not sent until it is tied to what it says now.
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    await press('Keep the note for what it says now');
    await press('Send 1');
    expect(hub.posts[0]).toMatchObject({ rev: '2', answer: { action: 'comment', comment: 'にほん' } });
  });

  it('comes back with a returned answer, and goes out again with it', async () => {
    hub.items = [confirmation(1)];
    hub.held = [{ id: 'back', source: 'action', itemId: '1', rev: '1', state: 'returned', title: 'Question 1', remainingMs: 0, reasonCode: 'unreachable', reason: 'x', answer: { action: 'choose', optionId: 'no', comment: 'kept' } }];
    await mount();
    expect(row('Question 1')).toHaveTextContent('(you chose: No 1)');
    expect(field('Question 1')).toHaveValue('kept');
    await press('Resend', row('Question 1'));
    expect(hub.posts[0].answer).toEqual({ action: 'choose', optionId: 'no', comment: 'kept' });
  });

  it('that came back by itself can be sent again by itself', async () => {
    hub.items = [confirmation(1)];
    hub.held = [{ id: 'back', source: 'action', itemId: '1', rev: '1', state: 'returned', title: 'Question 1', remainingMs: 0, reasonCode: 'unreachable', reason: 'x', answer: { action: 'comment', comment: 'alone' } }];
    await mount();
    expect(row('Question 1')).toHaveTextContent('(you chose: note only)');
    await press('Resend', row('Question 1'));
    expect(hub.posts[0].answer).toEqual({ action: 'comment', comment: 'alone' });
  });
});

describe('a note that is taken apart again', () => {
  const back = (answer: Record<string, unknown>) => ({
    id: 'back', source: 'action' as const, itemId: '1', rev: '1', state: 'returned' as const, title: 'Question 1', remainingMs: 0,
    reasonCode: 'unreachable', reason: 'x', answer,
  });

  it('keeps its field while all of it is erased to be written anew, also after a reload', async () => {
    hub.items = [confirmation(1)];
    const first = await mount();
    await press('Add a note to “Question 1”');
    type('Question 1', 'first words');
    first.unmount();
    await mount();
    const before = field('Question 1');
    act(() => { before.focus(); });
    type('Question 1', '');
    expect(field('Question 1')).toBe(before);
    expect(before).toHaveFocus();
  });

  it('stays erased where it came back by itself', async () => {
    hub.items = [confirmation(1)];
    hub.held = [back({ action: 'comment', comment: 'not this' })];
    await mount();
    act(() => { field('Question 1').focus(); });
    type('Question 1', '');
    expect(field('Question 1')).toHaveValue('');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    await key('Escape');
    expect(screen.queryByRole('textbox')).toBeNull();
    const { items } = JSON.parse(localStorage.getItem(DRAFTS_KEY)!);
    expect(loadDraftsOnOpen(() => localStorage, saysNothing)).toEqual(items);
    expect(Object.keys(items)).toHaveLength(1);
    await press('Dismiss', row('Question 1'));
    expect(JSON.parse(localStorage.getItem(DRAFTS_KEY)!).items).toEqual({});
  });

  it('stays with another choice made on an answer that came back', async () => {
    hub.items = [confirmation(1, { rev: '2' })];
    hub.held = [back({ action: 'choose', optionId: 'no', comment: 'kept' })];
    await mount();
    await choose('Yes 1');
    expect(field('Question 1')).toHaveValue('kept');
    await press('Send 1');
    expect(hub.posts[0].answer).toEqual({ action: 'choose', optionId: 'yes', comment: 'kept' });
  });
});

describe('what was written is not lost, and not moved to something else', () => {
  const back = (over: object = {}) => ({
    id: 'back', source: 'action' as const, itemId: '1', rev: '1', state: 'returned' as const, title: 'Question 1', remainingMs: 0,
    reasonCode: 'unreachable', reason: 'x', answer: { action: 'choose', optionId: 'no', comment: 'kept' }, ...over,
  });
  const saved = () => JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? '{"items":{}}').items;
  const writeElsewhere = (items: object) => localStorage.setItem(DRAFTS_KEY, JSON.stringify({ v: 1, items }));
  const told = () => act(() => { window.dispatchEvent(new StorageEvent('storage', { key: DRAFTS_KEY })); });
  const openNote = async (title: string) => {
    await press(`Add a note to “${title}”`);
    expect(field(title)).toHaveFocus();
  };

  it.each<[string, () => Promise<void>]>([
    ['its answer came back', async () => {
      await choose('Yes 1');
      await press('Send 1');
      await openNote('Question 2');
      hub.held = [{ ...hub.held[0], state: 'returned', remainingMs: 0, reasonCode: 'unreachable', reason: 'x', answer: { action: 'choose', optionId: 'yes' } }];
      await notify();
    }],
    ['its answer was taken back elsewhere', async () => {
      hub.held = [{ id: 'other', source: 'action', itemId: '1', rev: '1', state: 'held', title: 'Question 1', remainingMs: 5000, reasonCode: null, reason: null, answer: null }];
      await notify();
      await openNote('Question 2');
      hub.held = [];
      await notify();
    }],
  ])('keeps the focus in the field being written in when %s', async (_name, happen) => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await openNote('Question 1');
    await happen();
    expect(field('Question 2')).toHaveFocus();
  });

  it('keeps a note over its thread being archived and restored, asking once', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await openNote('Question 1');
    type('Question 1', 'long thought');
    act(() => { field('Question 1').blur(); });
    hub.unlisted = hub.items;
    hub.items = [];
    await notify();
    await notify();
    expect(hub.itemReads).toBe(1);
    expect(screen.queryByText(/answered elsewhere/)).toBeNull();
    hub.items = hub.unlisted;
    hub.unlisted = [];
    await notify();
    expect(field('Question 1')).toHaveValue('long thought');
  });

  it('drops a note once the hub says its item is closed, and says so', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await openNote('Question 1');
    type('Question 1', 'too late');
    hub.unlisted = [confirmation(1, { open: false })];
    hub.items = [];
    await notify();
    expect(saved()).toEqual({});
    expect(screen.getByText('1 item you had chosen for was answered elsewhere.')).toBeInTheDocument();
  });

  it('keeps what another tab of the browser wrote, though this one was not told', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    writeElsewhere({ 'action:1': { ...saved()['action:1'], comment: 'from the other tab' } });
    await choose('No 1');
    expect(saved()['action:1']).toMatchObject({ choiceId: 'no', comment: 'from the other tab' });
    writeElsewhere({ 'action:1': { ...saved()['action:1'], choiceId: 'yes', answer: confirmation(1).choices[0].answer, label: 'Yes 1' } });
    type('Question 1', 'typed here');
    expect(saved()['action:1']).toMatchObject({ choiceId: 'yes', comment: 'typed here' });
  });

  it('reads again, when told, the rows that are not being written in', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    await openNote('Question 1');
    type('Question 1', 'mine');
    const other = { rev: '1', choiceId: null, answer: null, label: '', holdId: null, accepted: false, returned: false };
    writeElsewhere({ 'action:1': { ...other, comment: 'theirs' }, 'action:2': { ...other, comment: 'second' } });
    told();
    expect(field('Question 1')).toHaveValue('mine');
    expect(field('Question 2')).toHaveValue('second');
  });

  it('sends what was pressed for though another tab writes while it waits its turn', async () => {
    let answer!: () => void;
    hub.items = [confirmation(1), confirmation(2)];
    hub.replyGate = new Promise((resolve) => { answer = resolve; });
    await mount();
    await choose('Yes 1');
    await choose('Yes 2');
    await press('Send 2');
    writeElsewhere({});
    told();
    await act(async () => { answer(); });
    await settle();
    expect(hub.posts.map((post) => [post.itemId, typeof post.id])).toEqual([['1', 'string'], ['2', 'string']]);
  });

  it('does not take back with the recommended choices what another tab wrote on one', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await press('Choose the rest as recommended');
    writeElsewhere({ 'action:1': { ...saved()['action:1'], comment: 'theirs' } });
    await press('Undo choosing');
    expect(saved()['action:1']).toMatchObject({ comment: 'theirs' });
  });

  it('does not send what another tab changed and this one has not shown', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    writeElsewhere({ 'action:1': { ...saved()['action:1'], comment: 'unseen' } });
    await press('Send 1');
    expect(hub.posts).toEqual([]);
    expect(field('Question 1')).toHaveValue('unseen');
  });

  it('keeps the note and its rev when what an answer that came back chose is gone', async () => {
    hub.items = [confirmation(1, { rev: '2', choices: [confirmation(1).choices[0]] })];
    hub.held = [back()];
    await mount();
    act(() => { field('Question 1').focus(); });
    type('Question 1', 'kept and more');
    expect(saved()['action:1']).toMatchObject({ comment: 'kept and more', rev: '1' });
    await choose('Yes 1');
    expect(saved()['action:1']).toMatchObject({ choiceId: 'yes', comment: 'kept and more', rev: '2' });
  });

  it('keeps the note when the returned answer is put away', async () => {
    hub.items = [confirmation(1, { rev: '2' })];
    hub.held = [back()];
    await mount();
    await choose('Yes 1');
    await choose('Yes 1');
    await press('Dismiss', row('Question 1'));
    expect(field('Question 1')).toHaveValue('kept');
  });

  it('stays on the content it was begun on while the field is emptied and written again', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await openNote('Question 1');
    type('Question 1', 'first');
    hub.items = [confirmation(1, { rev: '2' })];
    await notify();
    type('Question 1', '');
    type('Question 1', 'second');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    expect(saved()['action:1']).toMatchObject({ rev: '1', comment: 'second' });
    type('Question 1', '');
    act(() => { field('Question 1').blur(); });
    expect(saved()).toEqual({});
  });

  it('keeps the rev a note is being written on, though another tab chose again on what is shown now', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await openNote('Question 1');
    type('Question 1', 'on the first');
    hub.items = [confirmation(1, { rev: '2' })];
    await notify();
    writeElsewhere({ 'action:1': { ...saved()['action:1'], rev: '2', choiceId: 'yes', answer: confirmation(1).choices[0].answer, label: 'Yes 1' } });
    told();
    type('Question 1', 'on the first, going on');
    expect(saved()['action:1']).toMatchObject({ rev: '1', comment: 'on the first, going on' });
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    await choose('Yes 1');
    await press('Send 1');
    expect(hub.posts[0]).toMatchObject({ rev: '2', answer: { optionId: 'yes', comment: 'on the first, going on' } });
  });

  it('keeps a choice without a note over its thread being archived and restored', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await choose('Yes 1');
    hub.unlisted = hub.items;
    hub.items = [];
    await notify();
    await notify();
    expect(hub.itemReads).toBe(1);
    expect(screen.queryByText(/answered elsewhere/)).toBeNull();
    hub.items = hub.unlisted;
    hub.unlisted = [];
    await notify();
    expect(chosen()).toEqual(['RecommendedYes 1']);
  });

  it('does not bind a new note to the content an emptied one was begun on before a reload', async () => {
    hub.items = [confirmation(1)];
    const first = await mount();
    await openNote('Question 1');
    type('Question 1', 'first');
    type('Question 1', '');
    first.unmount();
    hub.items = [confirmation(1, { rev: '2' })];
    await mount();
    expect(saved()).toEqual({});
    await openNote('Question 1');
    type('Question 1', 'new');
    expect(saved()['action:1']).toMatchObject({ rev: '2' });
  });

  it('gives the focus back without moving the list', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    focusRow('Question 2');
    await press('Choose the rest as recommended');
    const focused = vi.spyOn(row('Question 2'), 'focus');
    await press('Close');
    expect(focused).toHaveBeenCalledWith({ preventScroll: true });
  });

  it.each(['Undo choosing', 'Close'])('keeps the focus on the list after %s', async (name) => {
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    focusRow('Question 2');
    await press('Choose the rest as recommended');
    const button = screen.getByRole('button', { name });
    act(() => { button.focus(); });
    await press(name);
    expect(row('Question 2')).toHaveFocus();
  });
});

describe('choosing the rest as recommended', () => {
  const recommend = () => press('Choose the rest as recommended');
  const noRecommendation = (id: number) => confirmation(id, {
    choices: confirmation(id).choices.map((choice) => ({ ...choice, recommended: false })),
  });

  it('chooses, without sending, only what may be answered that way, and takes back only what it chose', async () => {
    hub.items = [
      confirmation(1), confirmation(2), confirmation(3),
      confirmation(4, { openFirst: true, irreversible: true }),
      confirmation(5, { source: 'session_request', openFirst: true, choices: [] }),
      noRecommendation(6),
    ];
    await mount();
    await choose('No 3');
    expect(screen.getByRole('button', { name: 'Choose the rest as recommended' })).toHaveAccessibleDescription('Recommendations come from the agent that asked');
    await recommend();
    expect(chosen()).toEqual(['RecommendedYes 1', 'RecommendedYes 2', 'No 3']);
    expect(screen.getByText('Chose 2 recommended answers. You can change them before sending. 2 have to be opened to be answered.')).toBeInTheDocument();
    expect(hub.posts).toEqual([]);
    await choose('No 2');
    await choose('Yes 1');
    await choose('Yes 1');
    await press('Undo choosing');
    // Changed by hand, also back to what was put: not taken away.
    expect(chosen()).toEqual(['RecommendedYes 1', 'No 2', 'No 3']);
  });

  it('keeps to the thread the list is narrowed to', async () => {
    hub.items = [confirmation(1), confirmation(2, { threadId: 9, thread: { id: 9, title: 'Other', parent: null } })];
    await mount(1);
    await recommend();
    expect(Object.keys(JSON.parse(localStorage.getItem(DRAFTS_KEY)!).items)).toEqual(['action:1']);
  });
});

it('tells what a permission request is about after the name of the tool, as written', async () => {
  hub.items = [confirmation(1, { source: 'session_request', title: 'Bash', subject: 'git push\nrm -r build\u202e', choices: [], openFirst: true, commentable: null })];
  await mount();
  const title = document.querySelector('.action-row-title')!;
  expect(title).toHaveTextContent('Bash git pushU+000Arm -r buildU+202E');
});

describe('what a narrow screen is told of an item over the list', () => {
  // The bottom menu goes by this, at once, and comes back with it: not by what the history comes to hold.
  it('says that the list is covered as soon as the item is drawn, and no more once the list is back or the tab is gone', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)', addEventListener: () => {}, removeEventListener: () => {} }));
    hub.items = [confirmation(1)];
    const onCover = vi.fn();
    const view = render(<MemoryRouter><HotkeyProvider><WaitingItemsProvider enabled><ActionsTab isVisible onCover={onCover} /></WaitingItemsProvider></HotkeyProvider></MemoryRouter>);
    await settle();
    expect(onCover).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByText('Question 1', { selector: '.action-row-title' }));
    await settle();
    expect(onCover).toHaveBeenLastCalledWith(true);

    await press('Back');
    expect(onCover).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByText('Question 1', { selector: '.action-row-title' }));
    await settle();
    view.unmount();
    expect(onCover).toHaveBeenLastCalledWith(false);
  });
});
