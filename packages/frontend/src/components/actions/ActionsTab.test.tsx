// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../i18n';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import ActionRow from './ActionRow';
import ActionsTab from './ActionsTab';
import { DRAFTS_KEY } from './answerDrafts';
import { confirmation, FakeHub } from './testing';
import { GATHER_MS, WaitingItemsProvider } from './useWaitingItems';

const mocks = vi.hoisted(() => ({
  call: (() => {}) as unknown as FakeHub['call'],
  readOnly: false,
  channel: new Set<Record<string, ((...args: never[]) => void) | undefined>>(),
  rows: [] as string[],
}));

vi.mock('../../api/contractClient', () => ({ callApiWithStatus: (...args: Parameters<FakeHub['call']>) => mocks.call(...args) }));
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
    <HotkeyProvider><WaitingItemsProvider enabled><ActionsTab threadId={threadId} /></WaitingItemsProvider></HotkeyProvider>,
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
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    expect(within(row('A to-do')).queryByRole('button')).toBeNull();
  });

  it('is narrowed to a thread and its sub-threads', async () => {
    hub.items = [confirmation(1), confirmation(2, { threadId: 9, thread: { id: 9, title: 'Other', parent: null } })];
    await mount(1);
    expect(screen.queryByText('Question 2')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Confirm 1' })).toBeInTheDocument();
  });

  it('offers to open what cannot be answered from the list, and tells all of it there', async () => {
    hub.items = [confirmation(1, { openFirst: true })];
    await mount();
    expect(screen.queryByRole('button', { name: /Yes 1/ })).toBeNull();
    await press('Open', row('Question 1'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Question 1');
    expect(dialog).toHaveTextContent('Yes 1');
    expect(dialog).toHaveTextContent('In this version, answer it on the current screen.');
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
    expect(screen.getByText('Nothing to decide right now')).toBeInTheDocument();
  });

  it('does not say there is nothing while a source cannot be read', async () => {
    hub.unavailable = ['wiki_proposal'];
    await mount();
    expect(screen.queryByText('Nothing to decide right now')).toBeNull();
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
    expect(screen.getByText('Nothing to decide right now')).toBeInTheDocument();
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
    await wait(1);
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
    await press('Send again', row('Question 1'));
    expect(hub.posts).toMatchObject([{ itemId: '1', answer: { action: 'choose', optionId: 'no' } }]);
    expect(hub.posts[0].id).not.toBe('back');
    expect(row('Question 1')).toHaveTextContent('Sending in 5s');
  });

  const returnedFor = (id: string, over: object = {}) => ({
    id, source: 'action' as const, itemId: '1', rev: '1', state: 'returned' as const, title: 'Question 1', remainingMs: 0,
    reasonCode: 'unreachable', reason: 'x', answer: { action: 'choose', optionId: 'no' }, ...over,
  });

  it('offers to send again only an answer that one of the choices sends', async () => {
    hub.items = [confirmation(1)];
    hub.held = [returnedFor('back', { answer: { action: 'comment', comment: 'written elsewhere' } })];
    await mount();
    expect(screen.getByRole('button', { name: 'Send again' })).toHaveAttribute('aria-disabled', 'true');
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

describe('what the list and the sender know of the sources', () => {
  it('nowhere depends on where an item is kept', () => {
    for (const file of ['ActionRow.tsx', 'ActionGroup.tsx', 'SendBar.tsx', 'useSendAnswers.ts', 'answerDrafts.ts', 'ActionsTab.tsx', 'actionStore.ts']) {
      expect(readFileSync(join(__dirname, file), 'utf8'), file).not.toMatch(/['"](action|session_request|wiki_proposal)['"]/);
    }
  });
});
