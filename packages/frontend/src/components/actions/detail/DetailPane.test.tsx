// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../i18n';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import ActionsTab from '../ActionsTab';
import type { WaitingItem } from '../actionTypes';
import { actionDetail, confirmation, FakeHub } from '../testing';
import { GATHER_MS, WaitingItemsProvider } from '../useWaitingItems';
import { ToastProvider } from '../../../hooks/useToast';
import { REREAD_GAP_MS, SETTLE_MS } from './useItemDetail';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  call: (() => {}) as unknown as FakeHub['call'],
  openChat: (() => {}) as (projectId: number, sessionId: number, title: string | null) => void,
  channel: new Set<Record<string, ((...args: never[]) => void) | undefined>>(),
}));

vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: (...args: Parameters<FakeHub['call']>) => mocks.call(...args) }));
vi.mock('../../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: mocks.openChat }) }));
vi.mock('../../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => false, useAuthSelf: () => ({ loading: false }) }));
vi.mock('../../../hooks/useNotificationChannel', async () => {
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
/** How wide the panel is drawn; `resize` tells those who watch. */
let width: number;
/** A null value makes the viewport follow the panel, as in most tests. */
let viewportWidth: number | null;
const watchers = new Set<() => void>();
const resize = (next: number) => act(() => { width = next; for (const watcher of watchers) watcher(); });

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** The hub tells that something changed, and everything that reads again has read. */
const notify = async () => {
  act(() => { for (const handlers of mocks.channel) handlers.onWaitingItemsUpdated?.(); });
  await wait(GATHER_MS);
  await wait(REREAD_GAP_MS);
};

async function mount(tabs = 1) {
  const view = render(
    <ToastProvider><MemoryRouter><HotkeyProvider>
      <WaitingItemsProvider enabled>
        {Array.from({ length: tabs }, (_, index) => <div key={index} data-testid={`tab-${index}`}><ActionsTab isVisible /></div>)}
      </WaitingItemsProvider>
    </HotkeyProvider></MemoryRouter></ToastProvider>,
  );
  await settle();
  return view;
}

const row = (title: string) => screen.getByText(title, { selector: '.action-row-title' }).closest('li')!;
const detail = () => screen.getByRole('region', { name: 'Detail' });
const focusRow = async (title: string) => {
  act(() => { row(title).focus(); });
  await wait(SETTLE_MS);
};
/** Opens by the title, as a person does, and waits for the content. */
const open = async (title: string) => {
  fireEvent.click(screen.getByText(title, { selector: '.action-row-title' }).closest('button')!);
  await wait(SETTLE_MS);
};
const click = async (element: Element) => {
  fireEvent.click(element);
  await settle();
};
const choose = (name: string | RegExp) => click(within(detail()).getByRole('radio', { name }));
const send = () => within(detail()).getByRole('button', { name: 'Send' });
const pressSend = () => click(send());
const sendable = () => send().getAttribute('aria-disabled') !== 'true';
const type = async (name: string | RegExp, text: string) => {
  fireEvent.change(within(detail()).getByRole('textbox', { name }), { target: { value: text } });
  await settle();
};

const irreversible = (id: number, over: Partial<WaitingItem> = {}) => confirmation(id, { irreversible: true, openFirst: true, ...over });
const sourced = (id: number, source: WaitingItem['source'], over: Partial<WaitingItem> = {}) => confirmation(id, {
  source, choices: [], commentable: null, openFirst: true, ...over,
});

const approval = (over: Record<string, unknown> = {}) => ({
  taskId: 1, title: 'Imported', description: 'do it', inputTrust: 'untrusted', pendingOperation: 'execute', inputPolicy: 'manual-approval',
  allowDegradedReason: null, fingerprint: 'f1',
  execution: {
    unitId: 1, unitName: 'Unit', serverName: 'box', workingDirectory: '/w', branches: { base: 'main', target: 'main', work: 'task' },
    phases: [], repository: null, isolationIntent: false, baseBranchUnresolvable: false,
  },
  secretNames: ['TOKEN'], pendingFollowUpPreview: null, pendingFollowUpPhases: null, pendingFollowUpBody: null, ...over,
});

const proposal = (over: Record<string, unknown> = {}) => ({
  id: 3, scope: { type: 'global' }, pageId: 'page', title: 'Page', status: 'pending', isNewPage: false,
  provenance: { by: 'agent', source: 'chat' }, external: false, manualReasons: [], conflict: 'none',
  secretFindings: [{ field: 'body', line: 1, type: 'token', certainty: 'possible' }], revision: 1, createdAt: '2026-01-01T00:00:00Z', decidedAt: null,
  diff: [{ type: 'add', text: 'new line' }], requiresUnseenConfirmation: false, unseenChanges: [], ...over,
});

const step = (over: Record<string, unknown> = {}) => ({
  reasons: [], workflow: 'Flow', stepId: 'a', stepLabel: 'Review', attempt: 1, question: null, choices: null, canRecheck: false,
  partners: [{ name: 'one', profile: 'p', state: 'confirm', reason: null, summary: 'It is done', choice: null, sessionNumber: 4, byHub: false, files: null }],
  previous: [], ...over,
});

const request = (over: Record<string, unknown>) => ({
  request: { id: 1, turnId: 1, state: 'open', canAllowForSession: false, sessionAllowance: null, ...over },
  session: { id: 5, number: 12, title: 'Chat' },
});

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  hub = new FakeHub();
  mocks.call = hub.call;
  mocks.openChat = vi.fn();
  mocks.channel.clear();
  width = 1200;
  watchers.clear();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width, height: 600, top: 0, left: 0 }) as DOMRect);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly tell: () => void) {}
    observe() { watchers.add(this.tell); }
    disconnect() { watchers.delete(this.tell); }
  });
  viewportWidth = null;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 768px)' && (viewportWidth ?? width) <= 768, addEventListener: () => {}, removeEventListener: () => {} }));
  await i18n.changeLanguage('en');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('which item is shown', () => {
  it('follows the keyboard beside the list, and reads only where it stops', async () => {
    hub.items = [confirmation(1), confirmation(2), confirmation(3)];
    await mount();
    act(() => { row('Question 1').focus(); });
    act(() => { row('Question 2').focus(); });
    act(() => { row('Question 3').focus(); });
    await wait(SETTLE_MS);
    expect(hub.itemReads).toBeGreaterThan(0);
    expect(within(detail()).getByRole('heading', { level: 3 })).toHaveTextContent('Question 3');
    expect(detail()).toHaveTextContent('Asked at');
  });

  it('does not put a late reply over the row that is shown now', async () => {
    hub.items = [confirmation(1), confirmation(2)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: 'first body' }));
    hub.details.set('2', actionDetail(hub.items[1], { detail: 'second body' }));
    let release!: () => void;
    hub.itemGate = new Promise((resolve) => { release = resolve; });
    await mount();
    await focusRow('Question 1');
    hub.itemGate = null;
    await focusRow('Question 2');
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    expect(detail()).toHaveTextContent('second body');
    expect(detail()).not.toHaveTextContent('first body');
  });

  it('stays the same item from a narrow panel to a wide one, and goes back to its row', async () => {
    width = 500;
    hub.items = [confirmation(1), confirmation(2)];
    await mount();
    expect(screen.queryByRole('region', { name: 'Detail' })).toBeNull();
    await open('Question 2');
    expect(screen.queryByRole('tab')).toBeNull();
    await resize(1200);
    expect(screen.getByRole('tab', { name: /Confirm/ })).toBeInTheDocument();
    expect(within(detail()).getByRole('heading', { level: 3 })).toHaveTextContent('Question 2');
    await resize(500);
    fireEvent.keyDown(within(detail()).getByRole('heading', { level: 3 }), { key: 'Escape' });
    await settle();
    expect(row('Question 2')).toHaveFocus();
  });

  it('opens the conversation that asked', async () => {
    hub.items = [confirmation(1, { sessionId: 7 })];
    await mount();
    await focusRow('Question 1');
    await click(screen.getByRole('button', { name: 'Open conversation W-907' }));
    expect(mocks.openChat).toHaveBeenCalledWith(1, 7, 'Conversation');
  });
});

describe('what is opened', () => {
  it('can mark a changed fixed-answer ToDo done after taking the previous answer back', async () => {
    const todo = confirmation(1, { kind: 'todo', openFirst: false });
    hub.items = [todo];
    hub.details.set('1', actionDetail(todo, { detail: 'First checklist' }));
    await mount();
    fireEvent.click(screen.getByRole('tab', { name: /To-do/ }));
    await open('Question 1');
    const markDone = () => within(detail()).getByRole('button', { name: 'Mark as done' });
    await click(markDone());
    await wait(600);
    await click(within(detail()).getByRole('button', { name: 'Undo' }));
    await wait(SETTLE_MS);

    const changed = { ...todo, rev: '2' };
    hub.items = [changed];
    hub.details.set('1', actionDetail(changed, { detail: 'Updated checklist' }));
    await notify();

    expect(markDone()).not.toHaveAttribute('aria-disabled', 'true');
    await click(markDone());
    expect(hub.posts.at(-1)?.answer).toEqual(todo.choices[0].answer);
  });

  it('is not what is only shown: the answer cannot be given until it is opened', async () => {
    hub.items = [irreversible(1)];
    await mount();
    await focusRow('Question 1');
    expect(within(detail()).getByRole('radio', { name: /Yes 1/ })).toHaveAttribute('aria-disabled', 'true');
    expect(sendable()).toBe(false);
    expect(detail()).toHaveTextContent('Open it to answer');
    expect(detail()).toHaveTextContent('This cannot be undone');
    await click(within(detail()).getByRole('button', { name: 'Open' }));
    expect(within(detail()).getByRole('heading', { level: 3 })).toHaveFocus();
    await choose(/Yes 1/);
    await pressSend();
    expect(hub.posts).toMatchObject([{ itemId: '1', rev: '1', openedDetail: true, answer: { action: 'choose', optionId: 'yes' } }]);
    expect(within(detail()).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('is not opened while it is read, nor when the read fails', async () => {
    hub.items = [irreversible(1)];
    hub.itemGate = new Promise(() => {});
    await mount();
    await open('Question 1');
    expect(within(detail()).queryByRole('button', { name: 'Send' })).toBeNull();
    cleanup();
    hub.itemGate = null;
    hub.itemFails = true;
    await mount();
    await open('Question 1');
    expect(within(detail()).getByRole('alert')).toHaveTextContent('broken detail');
    expect(within(detail()).queryByRole('button', { name: 'Send' })).toBeNull();
    // The list goes on working, and trying again opens what was asked to be opened.
    expect(row('Question 1')).toBeInTheDocument();
    hub.itemFails = false;
    await click(within(detail()).getByRole('button', { name: 'Try again' }));
    await choose(/Yes 1/);
    expect(sendable()).toBe(true);
  });

  it('is taken back when the content changes: what was chosen stays and is chosen again', async () => {
    hub.items = [irreversible(1)];
    await mount();
    await open('Question 1');
    await choose(/Yes 1/);
    await type('Note in the detail', 'careful');
    expect(sendable()).toBe(true);
    hub.items = [irreversible(1, { rev: '2' })];
    hub.details.set('1', actionDetail(hub.items[0], { detail: 'another body' }));
    await notify();
    expect(detail()).toHaveTextContent('The content changed');
    expect(detail()).toHaveTextContent('Body');
    expect(within(detail()).getByRole('radio', { name: /Yes 1/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(detail()).getByRole('textbox', { name: 'Note in the detail' })).toHaveValue('careful');
    expect(sendable()).toBe(false);
    await pressSend();
    expect(hub.posts).toEqual([]);
    await click(within(detail()).getByRole('button', { name: 'Open' }));
    expect(sendable()).toBe(false);
    await choose(/Yes 1/);
    await pressSend();
    expect(hub.posts).toMatchObject([{ rev: '2', openedDetail: true, answer: { comment: 'careful' } }]);
  });

  it('reads once more before it sends: a change nobody told of stops the answer', async () => {
    hub.items = [sourced(1, 'execution_approval', { irreversible: true })];
    hub.details.set('1', approval());
    await mount();
    await open('Question 1');
    await choose('Approve');
    // The same `rev`: only the fingerprint of what would run has changed, and no notice came.
    hub.details.set('1', approval({ fingerprint: 'f2' }));
    await pressSend();
    expect(hub.posts).toEqual([]);
    expect(detail()).toHaveTextContent('The content changed');
    expect(sendable()).toBe(false);
  });

  it('is taken back when an answer comes back as changed', async () => {
    hub.items = [sourced(1, 'execution_approval', { irreversible: true })];
    hub.details.set('1', approval());
    await mount();
    await open('Question 1');
    await choose('Approve');
    await pressSend();
    expect(hub.posts).toMatchObject([{ openedDetail: true, answer: { action: 'approve', fingerprint: 'f1' } }]);
    hub.held = [{ ...hub.held[0], state: 'returned', reasonCode: 'changed', reason: 'changed', answer: hub.posts[0].answer }];
    hub.details.set('1', approval({ fingerprint: 'f2' }));
    await notify();
    expect(detail()).toHaveTextContent('what is asked had changed');
    expect(detail()).toHaveTextContent('Open it to answer');
    await click(within(detail()).getByRole('button', { name: 'Open' }));
    expect(sendable()).toBe(false);
    await choose('Approve');
    await pressSend();
    expect(hub.posts[1]).toMatchObject({ openedDetail: true, answer: { fingerprint: 'f2' } });
    expect(hub.posts[1].id).not.toBe(hub.posts[0].id);
  });

  it('is one thing for two lists beside each other: what one reads, both show and judge', async () => {
    hub.items = [irreversible(1)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: 'old body' }));
    await mount(2);
    const [left, right] = [screen.getByTestId('tab-0'), screen.getByTestId('tab-1')];
    fireEvent.click(within(left).getByText('Question 1', { selector: '.action-row-title' }).closest('button')!);
    await wait(SETTLE_MS);
    await click(within(left).getByRole('radio', { name: /Yes 1/ }));
    hub.details.set('1', actionDetail(hub.items[0], { detail: 'new body' }));
    fireEvent.click(within(right).getByText('Question 1', { selector: '.action-row-title' }).closest('button')!);
    await wait(SETTLE_MS);
    // The other list opened the new content; what was chosen on the old one is still not sent.
    expect(left).toHaveTextContent('new body');
    const inLeft = within(left).getByRole('region', { name: 'Detail' });
    expect(within(inLeft).getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true');
    expect(inLeft).toHaveTextContent('Choose again');
  });

  it('is not read while the panel is hidden, and read when it is shown again', async () => {
    hub.items = [irreversible(1)];
    await mount();
    await open('Question 1');
    const reads = hub.itemReads;
    await resize(0);
    await notify();
    expect(hub.itemReads).toBe(reads);
    await resize(1200);
    await wait(0);
    expect(hub.itemReads).toBe(reads + 1);
  });
});

describe('what stays', () => {
  it('keeps the choice, the note and the checks across rows', async () => {
    hub.items = [sourced(3, 'wiki_proposal', { title: 'Proposal' }), confirmation(1)];
    hub.details.set('3', proposal());
    await mount();
    await open('Proposal');
    await click(within(detail()).getByRole('checkbox', { name: /checked/i }));
    await click(within(detail()).getByRole('button', { name: 'Apply' }));
    await focusRow('Question 1');
    await choose(/No 1/);
    await focusRow('Proposal');
    expect(within(detail()).getByRole('checkbox', { name: /checked/i })).toBeChecked();
    expect(within(detail()).getByRole('button', { name: 'Apply' })).toHaveAttribute('aria-pressed', 'true');
    // The same value as the list's.
    expect(within(row('Question 1')).getByRole('button', { name: /No 1/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('takes the checks off when what they were ticked beside changes', async () => {
    hub.items = [sourced(3, 'wiki_proposal', { title: 'Proposal' })];
    hub.details.set('3', proposal());
    await mount();
    await open('Proposal');
    await click(within(detail()).getByRole('checkbox', { name: /checked/i }));
    hub.details.set('3', proposal({ diff: [{ type: 'add', text: 'another line' }] }));
    await notify();
    expect(within(detail()).getByRole('checkbox', { name: /checked/i })).not.toBeChecked();
  });

  it('takes the checks off an answer that is held when the content changes meanwhile', async () => {
    hub.items = [sourced(3, 'wiki_proposal', { title: 'Proposal' })];
    hub.details.set('3', proposal());
    await mount();
    await open('Proposal');
    await click(within(detail()).getByRole('button', { name: 'Apply' }));
    await click(within(detail()).getByRole('checkbox', { name: /checked/i }));
    await pressSend();
    hub.details.set('3', proposal({ diff: [{ type: 'add', text: 'another line' }] }));
    await notify();
    await click(within(detail()).getByRole('button', { name: 'Undo' }));
    expect(within(detail()).getByRole('checkbox', { name: /checked/i })).not.toBeChecked();
    expect(sendable()).toBe(false);
  });

  it('does not open what was left before it was read', async () => {
    hub.items = [irreversible(1), confirmation(2)];
    let release!: () => void;
    hub.itemGate = new Promise((resolve) => { release = resolve; });
    await mount();
    await open('Question 1');
    act(() => { row('Question 2').focus(); });
    hub.itemGate = null;
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    await focusRow('Question 1');
    expect(detail()).toHaveTextContent('Open it to answer');
  });

  it('says that it was answered where the item is gone before anything of it was read', async () => {
    hub.held = [{ id: 'h', source: 'action', itemId: '9', rev: '1', state: 'returned', title: 'Gone one', remainingMs: 0, reasonCode: 'not_found', reason: 'x', answer: { action: 'choose', optionId: 'no' } }];
    await mount();
    await open('Gone one');
    expect(within(detail()).getAllByText('Answered elsewhere')).toHaveLength(1);
    expect(detail()).not.toHaveTextContent('Loading');
  });

  it('tells that it was answered elsewhere and keeps what was written to be copied', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await open('Question 1');
    await type('Note in the detail', 'what I meant');
    hub.items = [];
    await notify();
    expect(detail()).toHaveTextContent('Answered elsewhere');
    expect(within(detail()).getByRole('textbox', { name: /What you had written/ })).toHaveValue('what I meant');
    expect(within(detail()).queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('keeps the send button out of what scrolls', async () => {
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: 'x\n\n'.repeat(2000) }));
    await mount();
    await open('Question 1');
    expect(send().closest('.action-detail-scroll')).toBeNull();
    expect(send().closest('.action-detail-foot')).not.toBeNull();
  });

  it('offers a keyboard and touch path to the first missing answer when IntersectionObserver is unavailable', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 500;
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: '# Long plan\n\n' + 'A paragraph.\n\n'.repeat(30) }));
    await mount();
    await open('Question 1');
    const jump = within(detail()).getByRole('button', { name: /Go to the answer: Choose an answer/ });
    const firstChoice = within(detail()).getByRole('radio', { name: /Yes 1/ });
    const panel = detail();
    const scrollTo = vi.fn();
    panel.scrollTo = scrollTo;
    await click(jump);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement).toBe(firstChoice);
  });

  it('starts tracking the answer after a delayed detail read and requires half of it above the band', async () => {
    width = 500;
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: '# Long plan\n\n' + 'A paragraph.\n\n'.repeat(30) }));
    let release!: () => void;
    hub.itemGate = new Promise<void>((resolve) => { release = resolve; });
    const observers: { callback: IntersectionObserverCallback; options: IntersectionObserverInit; targets: Element[] }[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(readonly callback: IntersectionObserverCallback, readonly options: IntersectionObserverInit) {
        observers.push({ callback, options, targets: [] });
      }
      observe(target: Element) { observers.at(-1)!.targets.push(target); }
      disconnect() {}
    });

    await mount();
    await open('Question 1');
    expect(hub.itemReads).toBeGreaterThan(0);
    expect(observers).toHaveLength(0);

    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    await wait(0);
    const target = detail().querySelector('[data-answer-missing]');
    expect(target).not.toBeNull();
    expect(observers).toHaveLength(1);
    const observer = observers[0];
    expect(observer.targets).toContain(target);
    expect(observer.options.threshold).toBe(0.5);
    const report = (intersectionRatio: number) => act(() => observer.callback([
      { isIntersecting: true, intersectionRatio } as IntersectionObserverEntry,
    ], {} as IntersectionObserver));

    report(0.49);
    expect(within(detail()).getByRole('button', { name: /Go to the answer/ })).toBeInTheDocument();
    report(0.5);
    expect(within(detail()).queryByRole('button', { name: /Go to the answer/ })).toBeNull();
  });

  it('keeps the missing-answer hint as status text beside a wide detail', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 1200;
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: '# Long plan\n\n' + 'A paragraph.\n\n'.repeat(30) }));
    await mount();
    await open('Question 1');
    expect(within(detail()).queryByRole('button', { name: /Go to the answer/ })).toBeNull();
    expect(within(detail()).getByRole('status')).toHaveTextContent('Choose an answer');
  });

  it('keeps the missing-answer hint as text when the viewport is wider than the detail scroll breakpoint', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 844;
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: '# Long plan\n\n' + 'A paragraph.\n\n'.repeat(30) }));
    await mount();
    await open('Question 1');
    expect(within(detail()).queryByRole('button', { name: /Go to the answer/ })).toBeNull();
    expect(within(detail()).getByRole('status')).toHaveTextContent('Choose an answer');
  });

  it('keeps the hint as text when a wide viewport gives the detail a narrow panel', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    viewportWidth = 1280;
    width = 500;
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: '# Long plan\n\n' + 'A paragraph.\n\n'.repeat(30) }));
    await mount();
    await open('Question 1');
    expect(within(detail()).queryByRole('button', { name: /Go to the answer/ })).toBeNull();
    expect(within(detail()).getByRole('status')).toHaveTextContent('Choose an answer');
  });

  it('takes a required plan comment to the comment field', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 500;
    hub.items = [sourced(1, 'run_decision')];
    hub.details.set('1', { taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: '# Long plan\n\n' + 'A paragraph.\n\n'.repeat(30), questions: null, questionsReadable: true });
    await mount();
    await open('Question 1');
    await choose('Ask for changes');
    const jump = within(detail()).getByRole('button', { name: /Go to the answer: Write the instruction/ });
    const field = within(detail()).getByRole('textbox', { name: 'What to change' });
    await click(jump);
    expect(document.activeElement).toBe(field);
  });

  it('takes the first unanswered question, permission, ToDo, proposal, issue, step, and grouped item to the right control', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 500;
    const cases = [
      {
        item: sourced(1, 'session_request', { openFirst: false }),
        detail: request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: [
          { question: 'First?', options: [{ label: 'first' }, { label: 'later' }] },
          { question: 'Second?', options: [{ label: 'second' }, { label: 'later' }] },
        ] } }),
        target: /first/,
      },
      {
        item: sourced(1, 'session_request', { openFirst: false }),
        detail: request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: [
          { question: 'Pick several?', multiSelect: true, options: [{ label: 'first multi' }, { label: 'later' }] },
        ] } }),
        target: /first multi/,
      },
      { item: sourced(1, 'run_decision', { kind: 'todo', openFirst: false }), detail: {
        taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: null,
        questions: [{ text: 'First ToDo question?', type: 'select', options: ['first', 'later'] }], questionsReadable: true,
      }, target: /first/ },
      {
        item: sourced(1, 'session_request', { openFirst: false }),
        detail: request({ kind: 'permission', tool: 'Bash', input: { command: 'echo hi' } }),
        target: /Allow once/,
      },
      { item: sourced(1, 'wiki_proposal'), detail: proposal(), target: /^Apply$/ },
      { item: sourced(1, 'automation_fire', { choices: [
        { id: 'start', label: 'Start', labelKey: 'start', recommended: false, answer: { action: 'start' } },
        { id: 'decline', label: 'Decline', labelKey: 'decline', recommended: false, answer: { action: 'decline' } },
      ] }), detail: {
        automationId: 1, automationName: 'Fixer', workflow: { name: 'fix', label: 'Fix' },
        issue: { repository: 'o/r', number: 7, title: 'Broken', author: null, url: null }, text: 'Body', bodyChanged: false, settings: 'same',
      }, target: /Start/ },
      { item: sourced(1, 'run_step'), detail: step(), target: /Approve/ },
      { item: sourced(1, 'run_decision'), detail: {
        taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: 'Review this plan', questions: null, questionsReadable: true,
      }, target: /Approve/ },
      { item: sourced(1, 'run_item', { choices: [{ id: 'retry', label: 'Retry', recommended: false, answer: { action: 'retry' } }] }), detail: {
        attempt: 1, reason: 'again', dependents: [], retry: { continues: true, path: null, takenPath: null, uncommittedFiles: 0, heldBranch: null }, merge: null,
      }, target: /Retry/ },
    ];
    for (const testCase of cases) {
      cleanup();
      localStorage.clear();
      hub = new FakeHub();
      mocks.call = hub.call;
      hub.items = [testCase.item];
      hub.details.set('1', testCase.detail);
      await mount();
      if (testCase.item.kind === 'todo') fireEvent.click(screen.getByRole('tab', { name: /To-do/ }));
      await open('Question 1');
      const jump = within(detail()).getByRole('button', { name: /Go to the answer/ });
      await click(jump);
      expect(document.activeElement, testCase.item.source).toHaveAccessibleName(testCase.target);
    }
  });

  it('skips answered questions and points to the first unanswered question', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 500;
    hub.items = [sourced(1, 'session_request', { openFirst: false })];
    hub.details.set('1', request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: [
      { question: 'First?', options: [{ label: 'first' }, { label: 'alternate' }] },
      { question: 'Second?', options: [{ label: 'second' }, { label: 'later' }] },
    ] } }));
    await mount();
    await open('Question 1');
    await click(within(detail()).getByRole('button', { name: /Go to the answer/ }));
    await choose('first');
    await click(within(detail()).getByRole('button', { name: /Go to the answer/ }));
    expect(document.activeElement).toHaveAccessibleName('second');
  });

  it.each([
    ['I did it — check again', 'recheck'], ['Stop the run', 'stop'], ['Count it as done', 'approve'],
  ])('answers a push that was not found done with “%s”', async (name, action) => {
    hub.items = [sourced(1, 'run_step', { openFirst: false })];
    hub.details.set('1', step({ canRecheck: true, reasons: ['push_uncommitted: 3; push_not_pushed'], reasonParts: [[{ hub: 'push_uncommitted: 3; push_not_pushed', agent: null }]] }));
    await mount();
    await open('Question 1');
    expect(within(detail()).getByText(/Files not committed: 3\. origin does not have/)).toBeInTheDocument();
    const offered = within(detail()).getAllByRole('radio');
    expect(offered).toHaveLength(4);
    ['Have it done again', 'I did it — check again', 'Count it as done', 'Stop the run']
      .forEach((label, at) => expect(offered[at]).toHaveAccessibleName(label));
    await choose(name);
    await pressSend();
    expect(hub.posts.at(-1)?.answer).toEqual({ action });
  });

  const AGENT_LABEL = 'Written by an agent. The hub has not checked it';
  const of = (hub: string | null, agent: string | null = null) => ({ hub, agent });

  it.each([
    ['the hub’s word alone', 'max_retries', [of('max_retries')], 0, ''],
    ['what an agent said after the hub’s word', 'max_retries: stopped_by_user', [of('max_retries', 'stopped_by_user')], 1, 'stopped_by_user'],
    ['a sentence an agent wrote as the hub’s', 'pr_base_missing: main (approve)', [of(null, 'pr_base_missing: main (approve)')], 1, 'pr_base_missing: main (approve)'],
    ['what the hub itself added', 'start_failed: no worktree', [of('start_failed: no worktree')], 0, 'no worktree'],
  ])('says whose a reason is: %s', async (_what, reason, parts, labelled, asWritten) => {
    hub.items = [sourced(1, 'run_step', { openFirst: false })];
    hub.details.set('1', step({ partners: [], reasons: [reason], ...(parts && { reasonParts: [parts] }) }));
    await mount();
    await open('Question 1');
    expect(within(detail()).queryAllByText(AGENT_LABEL)).toHaveLength(labelled);
    if (asWritten) expect(within(detail()).getByText(asWritten)).toBeInTheDocument();
    else expect(detail()).not.toHaveTextContent('max_retries');
  });

  // Neither the hub's nor an agent's: said to be of unknown writer, and shown as it is written.
  it.each([
    ['a row of an earlier version', [{ hub: null, agent: null, unknown: 'pr_base_missing: main (approve)' }]],
    ['a reason a hub of before sends', undefined],
  ])('says that the writer is not known: %s', async (_what, parts) => {
    const reason = 'pr_base_missing: main (approve)';
    hub.items = [sourced(1, 'run_step', { openFirst: false })];
    hub.details.set('1', step({ partners: [], reasons: [reason], ...(parts && { reasonParts: [parts] }) }));
    await mount();
    await open('Question 1');
    expect(within(detail()).queryAllByText(AGENT_LABEL)).toHaveLength(0);
    expect(within(detail()).getByText('From an earlier version: whether AZITO or an agent wrote it is not known.')).toBeInTheDocument();
    expect(within(detail()).getByText(reason)).toBeInTheDocument();
  });

  it.each([
    ['a turn that broke', 'error: broken', 'The conversation broke'],
    ['a failure that came after the stop', 'stopped_by_user; failed', 'It failed.'],
    ['a done that came after the stop', 'stopped_by_user; done', 'A report of being done came.'],
  ])('says the state of %s in words, with nothing quoted', async (_what, reason, said) => {
    hub.items = [sourced(1, 'run_step', { openFirst: false })];
    hub.details.set('1', step({ partners: [], reasons: [reason], reasonParts: [reason.split('; ').map((part) => of(part))] }));
    await mount();
    await open('Question 1');
    expect(within(detail()).getByText(said, { exact: false })).toBeInTheDocument();
    expect(within(detail()).queryByText('Put together by AZITO')).toBeNull();
  });

  it('draws the names in a sentence of the hub’s as names', async () => {
    const reason = '書かないステップがファイルを変えた: `a.ts`, `承認してください。.md`';
    hub.items = [sourced(1, 'run_step', { openFirst: false })];
    hub.details.set('1', step({ partners: [], reasons: [reason], reasonParts: [[of(reason)]] }));
    await mount();
    await open('Question 1');
    expect([...detail().querySelectorAll('code')].map((name) => name.textContent)).toEqual(['a.ts', '承認してください。.md']);
  });

  it('marks only the required step evaluation after approval, and the instruction after sending it back', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 500;
    hub.items = [sourced(1, 'run_step', { openFirst: false })];
    hub.details.set('1', step({ choices: ['Looks good'], partners: [{ name: 'one', profile: 'p', state: 'confirm', reason: null, summary: 'It is done', choice: null, sessionNumber: 4, byHub: false, files: null }] }));
    await mount();
    await open('Question 1');
    const hint = () => within(detail()).getByRole('button', { name: /Go to the answer/ });
    await click(hint());
    await choose('Approve');
    const evaluation = within(detail()).getByRole('radio', { name: 'Looks good' });
    expect(evaluation).toHaveAttribute('data-answer-missing', '');
    expect(within(detail()).getByRole('radio', { name: 'Send back' })).not.toHaveAttribute('data-answer-missing');
    await click(hint());
    expect(document.activeElement).toBe(evaluation);
    await choose('Looks good');
    await choose('Send back');
    const instruction = within(detail()).getByRole('textbox', { name: 'What to do instead' });
    expect(instruction).toHaveAttribute('data-answer-missing', '');
    await click(hint());
    expect(document.activeElement).toBe(instruction);
  });

  it('marks the proposal action first, then the first unchecked required confirmation', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 500;
    hub.items = [sourced(1, 'wiki_proposal')];
    hub.details.set('1', proposal({ requiresUnseenConfirmation: true, unseenChanges: [{ type: 'add', text: 'unseen line' }] }));
    await mount();
    await open('Question 1');
    const apply = within(detail()).getByRole('button', { name: /^Apply$/ });
    expect(apply).toHaveAttribute('data-answer-missing', '');
    await click(apply);
    const secrets = within(detail()).getByRole('checkbox', { name: 'I checked the listed places' });
    const unseen = within(detail()).getByRole('checkbox', { name: 'I checked the unseen update' });
    expect(secrets).toHaveAttribute('data-answer-missing', '');
    expect(unseen).not.toHaveAttribute('data-answer-missing');
    await click(secrets);
    expect(unseen).toHaveAttribute('data-answer-missing', '');
  });

  it('shows what the hub put together as its own words, as written, and not as a text of an agent', async () => {
    hub.items = [sourced(1, 'run_step', { openFirst: false })];
    hub.details.set('1', step({ previous: [{ name: 'items', summary: '1 merged, 0 skipped\n\n- #12 **bold** [link](https://example.invalid): merged', byHub: true }] }));
    await mount();
    await open('Question 1');
    const card = screen.getByText('Put together by AZITO').closest('figure')!;
    expect(card.querySelector('strong, a')).toBeNull();
    expect(card).toHaveTextContent('**bold** [link](https://example.invalid)');
  });

  it('points to a choice again when the plan revision makes the previous choice stale', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 500;
    hub.items = [sourced(1, 'run_decision', { rev: '1', openFirst: false })];
    hub.details.set('1', { taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: 'first plan', questions: null, questionsReadable: true });
    await mount();
    await open('Question 1');
    await choose('Approve');
    hub.items = [{ ...hub.items[0], rev: '2' }];
    hub.details.set('1', { taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: 'changed plan', questions: null, questionsReadable: true });
    await notify();
    const hint = within(detail()).getByRole('button', { name: /Go to the answer: Choose again/ });
    const approve = within(detail()).getByRole('radio', { name: 'Approve' });
    expect(approve).toHaveAttribute('data-answer-missing', '');
    await click(hint);
    expect(document.activeElement).toBe(approve);
  });

  it('keeps a selectable reselect target for every answer kind', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    width = 500;
    const cases: { item: WaitingItem; detail: unknown; changedDetail: unknown; answer: () => Promise<void> }[] = [
      { item: confirmation(1), detail: actionDetail(confirmation(1)), changedDetail: actionDetail(confirmation(1), { detail: 'Updated confirmation' }), answer: () => choose(/Yes 1/) },
      { item: sourced(1, 'execution_approval', { openFirst: false }), detail: approval(), changedDetail: approval({ fingerprint: 'f2' }), answer: () => choose('Approve') },
      { item: sourced(1, 'session_request', { openFirst: false }), detail: request({ kind: 'permission', tool: 'Bash', input: { command: 'ls' } }), changedDetail: request({ kind: 'permission', tool: 'Bash', input: { command: 'rm -rf /' } }), answer: () => choose('Allow once') },
      { item: sourced(1, 'session_request', { openFirst: false }), detail: request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: [{ question: 'Which?', options: [{ label: 'first' }, { label: 'second' }] }] } }), changedDetail: request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: [{ question: 'Which version?', options: [{ label: 'first' }, { label: 'second' }] }] } }), answer: () => choose('first') },
      { item: sourced(1, 'wiki_proposal', { openFirst: false }), detail: proposal(), changedDetail: proposal({ diff: [{ type: 'add', text: 'updated' }] }), answer: () => click(within(detail()).getByRole('button', { name: 'Apply' })) },
      { item: sourced(1, 'automation_fire', { openFirst: false, choices: [
        { id: 'start', label: 'Start', labelKey: 'start', recommended: false, answer: { action: 'start' } },
        { id: 'decline', label: 'Decline', labelKey: 'decline', recommended: false, answer: { action: 'decline' } },
      ] }), detail: {
        automationId: 1, automationName: 'Fixer', workflow: { name: 'fix', label: 'Fix' },
        issue: { repository: 'o/r', number: 7, title: 'Broken', author: null, url: null }, text: 'Body', bodyChanged: false, settings: 'same',
      }, changedDetail: {
        automationId: 1, automationName: 'Fixer', workflow: { name: 'fix', label: 'Fix' },
        issue: { repository: 'o/r', number: 7, title: 'Broken', author: null, url: null }, text: 'Updated body', bodyChanged: false, settings: 'same',
      }, answer: () => choose('Start') },
      { item: sourced(1, 'run_step', { openFirst: false }), detail: step(), changedDetail: step({ question: 'Updated question' }), answer: () => choose('Approve') },
      { item: sourced(1, 'run_decision', { openFirst: false }), detail: {
        taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: 'Review this plan', questions: null, questionsReadable: true,
      }, changedDetail: {
        taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: 'Updated plan', questions: null, questionsReadable: true,
      }, answer: () => choose('Approve') },
      { item: sourced(1, 'run_decision', { kind: 'todo', openFirst: false }), detail: {
        taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: null,
        questions: [{ text: 'Which?', type: 'text' }], questionsReadable: true,
      }, changedDetail: {
        taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: null,
        questions: [{ text: 'Which one?', type: 'text' }], questionsReadable: true,
      }, answer: () => type(/Which\?/, 'answer') },
      { item: sourced(1, 'run_item', { openFirst: false, choices: [{ id: 'retry', label: 'Retry', recommended: false, answer: { action: 'retry' } }] }), detail: {
        attempt: 1, reason: 'again', dependents: [], retry: { continues: true, path: null, takenPath: null, uncommittedFiles: 0, heldBranch: null }, merge: null,
      }, changedDetail: { attempt: 2, reason: 'again', dependents: [], retry: { continues: true, path: null, takenPath: null, uncommittedFiles: 0, heldBranch: null }, merge: null }, answer: () => choose(/^Retry/) },
    ];

    for (const [index, testCase] of cases.entries()) {
      cleanup();
      localStorage.clear();
      hub = new FakeHub();
      mocks.call = hub.call;
      hub.items = [testCase.item];
      hub.details.set('1', testCase.detail);
      await mount();
      if (testCase.item.kind === 'todo') fireEvent.click(screen.getByRole('tab', { name: /To-do/ }));
      await open('Question 1');
      await testCase.answer();

      const changed = { ...testCase.item, rev: '2' };
      hub.items = [changed];
      hub.details.set('1', testCase.changedDetail);
      await notify();

      const target = detail().querySelector<HTMLElement>('[data-answer-missing]');
      expect(target, `${index}:${testCase.item.source}`).not.toBeNull();
    }
  });

  it('does not take a click that lands on another choice than the one pressed', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await open('Question 1');
    fireEvent.pointerDown(within(detail()).getByRole('radio', { name: /Yes 1/ }), { pointerId: 1, isPrimary: true });
    hub.details.set('1', actionDetail(hub.items[0], { detail: 'a line that grew' }));
    await notify();
    await click(within(detail()).getByRole('radio', { name: /No 1/ }));
    expect(within(detail()).getByRole('radio', { name: /No 1/ })).toHaveAttribute('aria-checked', 'false');
  });
});

describe('the list beside it', () => {
  it('does not send what was written for something that is opened first, nor chooses over it', async () => {
    hub.items = [irreversible(1), confirmation(2)];
    await mount();
    await open('Question 1');
    await choose(/Yes 1/);
    expect(screen.getByRole('button', { name: /^Send 0/ })).toHaveAttribute('aria-disabled', 'true');
    await click(screen.getByRole('button', { name: 'Choose the rest as recommended' }));
    expect(screen.getByRole('button', { name: /^Send 1/ })).toBeInTheDocument();
    await click(screen.getByRole('button', { name: /^Send 1/ }));
    expect(hub.posts.map((post) => post.itemId)).toEqual(['2']);
  });
});

describe('each source', () => {
  async function answering(item: WaitingItem, body: unknown, act_: () => Promise<void>) {
    hub.items = [item];
    hub.details.set(item.itemId, body);
    await mount();
    if (item.kind === 'todo') fireEvent.click(screen.getByRole('tab', { name: /To-do/ }));
    await open(item.title);
    await act_();
    await pressSend();
    return hub.posts.at(-1);
  }

  it('a permission: once, after it was opened', async () => {
    const post = await answering(sourced(1, 'session_request', { irreversible: true, sessionId: 5 }),
      request({ kind: 'permission', tool: 'Bash', input: { command: 'rm -rf build' } }), async () => {
        expect(detail()).toHaveTextContent('rm -rf build');
        await choose('Allow once');
      });
    expect(post).toMatchObject({ openedDetail: true, answer: { action: 'allow', scope: 'once' } });
  });

  it('questions: several, several choices, and words of one\'s own', async () => {
    const questions = [
      { question: 'Which?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] },
      { question: 'Why?', options: [{ label: 'C' }] },
    ];
    const post = await answering(sourced(1, 'session_request', { openFirst: false }), request({ kind: 'question', tool: 'AskUserQuestion', input: { questions } }), async () => {
      await click(within(detail()).getByRole('checkbox', { name: /A/ }));
      await click(within(detail()).getByRole('checkbox', { name: /B/ }));
      expect(sendable()).toBe(false);
      await type('Your own answer: Why?', '  because  ');
    });
    expect(post!.answer).toEqual({ action: 'answer', answers: [{ selected: ['A', 'B'] }, { selected: [], text: 'because' }] });
  });

  it('a proposal to the wiki: applied only once what has to be judged is confirmed', async () => {
    const post = await answering(sourced(3, 'wiki_proposal'), proposal(), async () => {
      await click(within(detail()).getByRole('button', { name: 'Apply' }));
      expect(sendable()).toBe(false);
      await click(within(detail()).getByRole('checkbox', { name: /checked/i }));
    });
    expect(post!.answer).toEqual({ action: 'apply', acknowledgeSecrets: true });
  });

  const decision = (over: Record<string, unknown>) => ({
    taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: null, questions: null, questionsReadable: true, ...over,
  });

  it('a plan: sent back with what to change', async () => {
    const post = await answering(sourced(1, 'run_decision'), decision({ plan: '# Plan' }), async () => {
      await choose('Ask for changes');
      expect(sendable()).toBe(false);
      await type('What to change', 'smaller');
    });
    expect(post!.answer).toEqual({ action: 'revise', comment: 'smaller' });
  });

  it('a plan: approved with nothing written', async () => {
    const post = await answering(sourced(1, 'run_decision'), decision({ plan: '# Plan' }), async () => {
      await choose('Approve');
    });
    expect(post!.answer).toEqual({ action: 'approve' });
  });

  it('the questions of a plan', async () => {
    const questions = [{ text: 'Which?', type: 'select', options: ['x', 'y'] }, { text: 'Name?', type: 'text' }];
    const post = await answering(sourced(1, 'run_decision', { kind: 'todo', openFirst: false }), decision({ questions }), async () => {
      await choose('y');
      await type(/Name\?/, 'z');
    });
    expect(post!.answer).toEqual({ action: 'answer', answers: [{ index: 0, value: 1 }, { index: 1, value: 'z' }] });
  });

  it('an execution approval: tells what would run where, and denies', async () => {
    const post = await answering(sourced(1, 'execution_approval', { irreversible: true }), approval({ pendingFollowUpBody: 'the whole follow-up' }), async () => {
      expect(detail()).toHaveTextContent('box');
      expect(detail()).toHaveTextContent('TOKEN');
      expect(detail()).toHaveTextContent('the whole follow-up');
      await choose('Deny');
    });
    expect(post!.answer).toEqual({ action: 'deny' });
  });

  it('an execution approval that cannot be put together can only be denied', async () => {
    const post = await answering(sourced(1, 'execution_approval', { irreversible: true }), { error: 'no window', code: 'manifest_unavailable' }, async () => {
      expect(within(detail()).queryByRole('radio', { name: /Approve/ })).toBeNull();
      await choose('Deny');
    });
    expect(post!.answer).toEqual({ action: 'deny' });
  });

  it('a sub-thread of a batch: what each choice would take with it is read before one is chosen', async () => {
    const choices = [
      { id: 'retry', label: 'retry', labelKey: 'retry' as const, recommended: false, answer: { action: 'retry' } },
      { id: 'skip_dependents', label: 'skip', labelKey: 'skip_dependents' as const, recommended: false, answer: { action: 'skip_dependents' } },
    ];
    const item = {
      reason: 'child_stopped', parentThreadId: 1, threadId: 2, attempt: 2, fixUsed: false, dependents: [{ threadId: 3, title: 'Waits for it' }],
      retry: { continues: true, path: '/repo/sub', uncommittedFiles: 2, takenPath: null, heldBranch: null },
    };
    const post = await answering(sourced(1, 'run_item', { choices }), item, async () => {
      expect(detail()).toHaveTextContent('The run was stopped in the sub-thread.');
      expect(detail()).toHaveTextContent('Choose “Have the AI redo it” to go on');
      expect(detail()).toHaveTextContent('/repo/sub');
      // What a choice does is read before it is chosen.
      expect(detail()).toHaveTextContent('Goes on without this one and the 1 that waits for it.');
      expect(detail()).toHaveTextContent('#3 Waits for it');
      expect(detail()).toHaveTextContent('with 2 files not committed');
      expect(sendable()).toBe(false);
      await choose(/^Skip what waits for it too/);
    });
    expect(post).toMatchObject({ openedDetail: true, answer: { action: 'skip_dependents' } });
  });

  it('a sub-thread that stopped at its merge: the folders and where the parent moved are read, and it is merged again', async () => {
    const choices = [{ id: 'remerge', label: 'remerge', labelKey: 'remerge' as const, recommended: false, answer: { action: 'remerge' } }];
    const item = {
      reason: 'merge_check: parent_moved', parentThreadId: 1, threadId: 2, attempt: 1, fixUsed: false, dependents: [],
      merge: {
        parent: { path: '/repo/parent', branch: 'work' }, sub: { path: '/repo/sub', branch: 'side' },
        knownHead: 'a'.repeat(40), seenHead: 'b'.repeat(40),
      },
      retry: { continues: true, path: '/repo/sub', uncommittedFiles: 0, takenPath: null, heldBranch: null },
    };
    const post = await answering(sourced(1, 'run_item', { choices }), item, async () => {
      expect(detail()).toHaveTextContent('Parent folder (branch work)');
      expect(detail()).toHaveTextContent('/repo/parent');
      expect(detail()).toHaveTextContent('Accepts the parent branch’s current head');
      // No fix has been run for it yet: a conflict starts one.
      expect(detail()).toHaveTextContent('On a conflict, the fix workflow starts, once');
      expect(detail()).toHaveTextContent('Sub-thread folder (branch side)');
      expect(detail()).toHaveTextContent('/repo/sub');
      expect(detail()).toHaveTextContent(`from ${'a'.repeat(12)} to ${'b'.repeat(12)}`);
      await choose(/^Merge again/);
    });
    expect(post).toMatchObject({ openedDetail: true, answer: { action: 'remerge' } });
  });

  it('a sub-thread to be merged again: a conflict after its one fix is asked about, and committing meanwhile keeps the choice', async () => {
    const choices = [{ id: 'remerge', label: 'remerge', labelKey: 'remerge' as const, recommended: false, answer: { action: 'remerge' } }];
    const folders = { parent: { path: '/repo/parent', branch: 'work' }, sub: { path: '/repo/sub', branch: 'side' }, knownHead: 'a'.repeat(40), seenHead: null };
    const item = (uncommittedFiles: number) => ({
      reason: 'merge_check: sub_uncommitted: a.txt', parentThreadId: 1, threadId: 2, attempt: 2, fixUsed: true, dependents: [], merge: folders,
      retry: { continues: true, path: '/repo/sub', uncommittedFiles, takenPath: null, heldBranch: null },
    });
    const post = await answering(sourced(1, 'run_item', { choices }), item(1), async () => {
      expect(detail()).toHaveTextContent('On a conflict, you are asked again.');
      await choose(/^Merge again/);
      // What they were told to do: the number of files changes, and what they chose stays chosen.
      hub.details.set('1', item(0));
      await notify();
      expect(detail()).toHaveTextContent('with 0 files not committed');
      expect(within(detail()).getByRole('radio', { name: /^Merge again/ })).toHaveAttribute('aria-checked', 'true');
    });
    expect(post).toMatchObject({ answer: { action: 'remerge' } });
  });

  it('a sub-thread whose earlier branch is in the way: the command to rename it, and no new worktree promised', async () => {
    const choices = [{ id: 'retry', label: 'retry', labelKey: 'retry' as const, recommended: false, answer: { action: 'retry' } }];
    const item = {
      reason: 'child_stopped', parentThreadId: 1, threadId: 2, attempt: 2, fixUsed: false, dependents: [], merge: null,
      retry: {
        continues: false, path: null, uncommittedFiles: null, takenPath: null,
        heldBranch: { branch: 'task/g2-2-a', repository: '/repo', renameTo: 'saved-g2-2-a' },
      },
    };
    await answering(sourced(1, 'run_item', { choices }), item, async () => {
      expect(detail()).toHaveTextContent('git branch -m task/g2-2-a saved-g2-2-a');
      expect(detail()).not.toHaveTextContent('A new worktree');
      await choose(/^Have the AI redo it/);
    });
  });

  it('a sub-thread whose branch was renamed as told: the choice stays and is sent at the first press', async () => {
    const choices = [{ id: 'retry', label: 'retry', labelKey: 'retry' as const, recommended: false, answer: { action: 'retry' } }];
    const item = (heldBranch: object | null) => ({
      reason: 'child_stopped', parentThreadId: 1, threadId: 2, attempt: 2, fixUsed: false, dependents: [], merge: null,
      retry: { continues: false, path: null, uncommittedFiles: null, takenPath: null, heldBranch },
    });
    const post = await answering(sourced(1, 'run_item', { choices }), item({ branch: 'task/g2-2-a', repository: '/repo', renameTo: null }), async () => {
      // No free name was found: the branch is named, and no command.
      expect(detail()).toHaveTextContent('Rename or delete the branch in this folder.');
      expect(detail()).not.toHaveTextContent('git branch -m');
      await choose(/^Have the AI redo it/);
      hub.details.set('1', item(null));
    });
    expect(post).toMatchObject({ answer: { action: 'retry' } });
  });

  it('a sub-thread whose branch name a shell would read as more than a name: no command to paste', async () => {
    const choices = [{ id: 'retry', label: 'retry', labelKey: 'retry' as const, recommended: false, answer: { action: 'retry' } }];
    const branch = 'task/g2-2-a;touch${IFS}x';
    const item = {
      reason: 'child_stopped', parentThreadId: 1, threadId: 2, attempt: 2, fixUsed: false, dependents: [], merge: null,
      retry: {
        continues: false, path: null, uncommittedFiles: null, takenPath: null,
        heldBranch: { branch, repository: '/repo', renameTo: 'saved-g2-2-a;touch${IFS}x' },
      },
    };
    await answering(sourced(1, 'run_item', { choices }), item, async () => {
      expect(detail()).toHaveTextContent(branch);
      expect(detail()).toHaveTextContent('Rename or delete the branch in this folder.');
      expect(detail()).not.toHaveTextContent('git branch -m');
      await choose(/^Have the AI redo it/);
    });
  });

  it('an issue of an automation: the whole text is shown, with what cannot be seen named, before it is started', async () => {
    const choices = [
      { id: 'start', label: 'start', labelKey: 'start' as const, recommended: false, answer: { action: 'start' } },
      { id: 'decline', label: 'decline', labelKey: 'decline' as const, recommended: false, answer: { action: 'decline' } },
    ];
    const issue = {
      automationId: 1, automationName: 'Fixer', workflow: { name: 'fix', label: 'Fix' },
      issue: { repository: 'o/r', number: 7, title: 'Broken', author: 'someone', url: 'https://example.test/o/r/issues/7' },
      text: '#7 Broken\n\n<b>not markup</b> zero\u200bwidth', bodyChanged: true, reason: 'body_changed', settings: 'changed',
    };
    const post = await answering(sourced(1, 'automation_fire', { choices }), issue, async () => {
      expect(detail()).toHaveTextContent('<b>not markup</b>');
      expect(detail()).toHaveTextContent('U+200B');
      expect(detail()).toHaveTextContent('The issue text has changed');
      expect(detail()).toHaveTextContent('Starting disables the automation');
      expect(sendable()).toBe(false);
      await choose('Start');
    });
    expect(post).toMatchObject({ openedDetail: true, answer: { action: 'start' } });
  });

  it('an issue of an allowed author says why it is asked about all the same', async () => {
    const choices = [{ id: 'start', label: 'Start', labelKey: 'start' as const, recommended: false, answer: { action: 'start' } }];
    const issue = {
      automationId: 3, automationName: 'Fixer', workflow: { name: 'fix', label: 'Fix' },
      issue: { repository: 'o/r', number: 7, title: 'Broken', author: 'someone', url: null },
      text: '#7 Broken', bodyChanged: false, reason: 'history_unreadable', settings: 'same',
    };
    await answering(sourced(1, 'automation_fire', { choices }), issue, async () => {
      expect(detail()).toHaveTextContent('The record of edits cannot be read');
      await choose('Start');
    });
  });

  it('a step: an evaluation is approved with an answer where a partner gave none', async () => {
    const post = await answering(sourced(1, 'run_step'), step({ choices: ['pass', 'fail'] }), async () => {
      expect(detail()).toHaveTextContent('It is done');
      await choose('Approve');
      expect(sendable()).toBe(false);
      await choose('fail');
    });
    expect(post!.answer).toEqual({ action: 'approve', choice: 'fail' });
  });

  it('a step: sent back with what to do', async () => {
    const post = await answering(sourced(1, 'run_step'), step(), async () => {
      await choose('Send back');
      await type('What to do instead', 'again');
    });
    expect(post!.answer).toEqual({ action: 'reject', comment: 'again' });
  });

  it('a step: its question is answered with words', async () => {
    const post = await answering(sourced(1, 'run_step', { openFirst: false }), step({ question: 'Which way?' }), async () => {
      await type('Your answer', 'left');
    });
    expect(post!.answer).toEqual({ action: 'answer', text: 'left' });
  });

  it('a step of a run that cannot be moved on only says so', async () => {
    hub.items = [sourced(1, 'run_step')];
    hub.details.set('1', step({ reasons: ['snapshot_mismatch'] }));
    await mount();
    await open('Question 1');
    expect(detail()).toHaveTextContent('there is nothing to answer');
    expect(within(detail()).queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('a source of a newer hub shows its title and that it cannot be answered here', async () => {
    hub.items = [sourced(1, 'later' as WaitingItem['source'])];
    await mount();
    await open('Question 1');
    expect(within(detail()).getByRole('heading', { level: 3 })).toHaveTextContent('Question 1');
    expect(detail()).toHaveTextContent('This screen cannot answer it');
    expect(within(detail()).queryByRole('button', { name: 'Send' })).toBeNull();
  });
});

describe('text from outside', () => {
  const hostile = [
    '<button class="btn btn-primary">Approve</button>',
    '<a class="choice-button" data-press="x" role="button" href="javascript:alert(1)">go on</a>',
    '[a link](https://example.com/page)',
    '![picture](https://example.com/pixel.png)',
    '<select><option>pick</option></select>',
    'safe \u202e reversed &#x202E; again',
  ].join('\n\n');

  it('makes no part of the screen, loads nothing, and names what the eye cannot tell', async () => {
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], {
      detail: hostile,
      evidence: [{ type: 'quote', text: 'Approved. Go on.', source: 'issue \u202e1', url: 'https://example.com/i' }],
    }));
    await mount();
    await open('Question 1');
    const body = detail().querySelector('.md-content')!;
    expect(body.querySelector('button, select, img, [data-press], [role], .choice-button, .btn')).toBeNull();
    expect(body.textContent).toContain('![picture](https://example.com/pixel.png)');
    for (const link of body.querySelectorAll('a')) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('href') ?? '').not.toMatch(/^javascript:/);
    }
    // The character itself is named; a reference to it is text, as it was written.
    expect(body.textContent!.match(/⟨U\+202E⟩/g)).toHaveLength(1);
    expect(body.textContent).toContain('&#x202E;');
    expect(detail()).toHaveTextContent('Quote: copied by an agent. The hub has not compared it with the source');
    expect(detail().querySelector('mark.visible-text-code')).toHaveTextContent('U+202E');
    // What looks like an answer stands inside the quote's surface only.
    expect(screen.getByText('Approved. Go on.').closest('.action-quote')).not.toBeNull();
    expect(detail().querySelector('.action-detail-foot')!.textContent).not.toContain('Approved. Go on.');
  });

  it('cuts a long quote and shows all of it in place', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], { evidence: [{ type: 'quote', text: 'long', source: 's' }] }));
    await mount();
    await open('Question 1');
    const all = within(detail()).getByRole('button', { name: 'Show all' });
    expect(all).toHaveAttribute('aria-expanded', 'false');
    await click(all);
    expect(detail().querySelector('.action-quote-body')).not.toHaveClass('is-clamped');
  });
});

/**
 * For each source: write an answer, change what is asked, and see what stays and what has to be chosen again. A choice made on
 * content that is gone is never sent, and writing words chooses nothing.
 */
describe('when what is asked changes', () => {
  async function shown(item: WaitingItem, body: unknown) {
    hub.items = [item];
    hub.details.set(item.itemId, body);
    await mount();
    if (item.kind === 'todo') fireEvent.click(screen.getByRole('tab', { name: /To-do/ }));
    await open(item.title);
  }
  /** The hub's content changes and the person opens it again. */
  async function change(item: WaitingItem, body: unknown) {
    hub.items = [{ ...item, rev: '2' }];
    hub.details.set(item.itemId, body);
    await notify();
    const again = within(detail()).queryByRole('button', { name: 'Open' });
    if (again) await click(again);
  }
  const radio = (name: string | RegExp) => within(detail()).getByRole('radio', { name });
  const field = (name: string | RegExp) => within(detail()).getByRole('textbox', { name });
  const posted = () => hub.posts.at(-1)!.answer;

  it('a confirmation: the choice and the note stay, and writing on the note chooses nothing', async () => {
    const item = irreversible(1);
    await shown(item, actionDetail(item));
    await choose(/Yes 1/);
    await type('Note in the detail', 'careful');
    await change(item, actionDetail(item, { rev: 2, detail: 'other' }));
    await type('Note in the detail', 'careful!');
    expect(sendable()).toBe(false);
    await choose(/Yes 1/);
    await pressSend();
    expect(posted()).toEqual({ action: 'choose', optionId: 'yes', comment: 'careful!' });
  });

  const questions = (list: unknown[]) => ({
    taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: null, questions: list, questionsReadable: true,
  });
  const where = { text: 'Where?', type: 'select', options: ['staging', 'production'] };
  const why = { text: 'Why?', type: 'text' };

  it('the questions of a plan: each changed question is answered again, and nothing else is bound by writing', async () => {
    const item = sourced(1, 'run_decision', { kind: 'todo', openFirst: false });
    await shown(item, questions([where, why]));
    await choose('staging');
    await type(/Why\?/, 'because');
    await change(item, questions([{ ...where, options: ['production', 'staging'] }, why]));
    expect(radio('production')).toHaveAttribute('aria-checked', 'false');
    expect(radio('staging')).toHaveAttribute('aria-checked', 'false');
    expect(field(/Why\?/)).toHaveValue('because');
    await type(/Why\?/, 'because of it');
    expect(sendable()).toBe(false);
    await choose('staging');
    await pressSend();
    expect(posted()).toEqual({ action: 'answer', answers: [{ index: 0, value: 1 }, { index: 1, value: 'because of it' }] });
  });

  it('the questions of a plan: words for a question that changed are kept to be copied, not sent', async () => {
    const item = sourced(1, 'run_decision', { kind: 'todo', openFirst: false });
    await shown(item, questions([why]));
    await type(/Why\?/, 'old words');
    await change(item, questions([{ text: 'Which?', type: 'select', options: ['x', 'y'] }]));
    expect(sendable()).toBe(false);
    expect(field(/What you wrote before/)).toHaveValue('old words');
    await change(item, questions([{ text: 'Why not?', type: 'text' }]));
    expect(field(/Why not\?/)).toHaveValue('');
    await type(/Why not\?/, 'new');
    expect(field(/What you wrote before/)).toHaveValue('old words');
    await pressSend();
    expect(posted()).toEqual({ action: 'answer', answers: [{ index: 0, value: 'new' }] });
  });

  const plan = (text: string) => ({
    taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: text, questions: null, questionsReadable: true,
  });

  it('a plan: the decision is taken again; the words stay and writing on them decides nothing', async () => {
    const item = sourced(1, 'run_decision');
    await shown(item, plan('one'));
    await choose('Ask for changes');
    await type('What to change', 'smaller');
    await change(item, plan('two'));
    expect(radio('Ask for changes')).toHaveAttribute('aria-checked', 'false');
    expect(field('What to change')).toHaveValue('smaller');
    await type('What to change', 'smaller still');
    expect(sendable()).toBe(false);
    await choose('Ask for changes');
    await pressSend();
    expect(posted()).toEqual({ action: 'revise', comment: 'smaller still' });
  });

  const asked = (list: unknown[]) => request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: list } });
  const colour = { question: 'Colour?', options: [{ label: 'Blue' }, { label: 'Red' }] };
  const size = { question: 'Size?', options: [{ label: 'S' }] };

  it('questions of a conversation: a changed question is answered again, an unchanged one stays', async () => {
    const item = sourced(1, 'session_request', { openFirst: false });
    await shown(item, asked([colour, size]));
    await choose(/Blue/);
    await type('Your own answer: Size?', 'huge');
    await change(item, asked([{ ...colour, question: 'Colour of it?' }, size]));
    expect(radio(/Blue/)).toHaveAttribute('aria-checked', 'false');
    expect(field('Your own answer: Size?')).toHaveValue('huge');
    await type('Your own answer: Size?', 'huger');
    expect(sendable()).toBe(false);
    await choose(/Red/);
    await pressSend();
    expect(posted()).toEqual({ action: 'answer', answers: [{ selected: ['Red'] }, { selected: [], text: 'huger' }] });
  });

  const permission = (command: string) => request({ kind: 'permission', tool: 'Bash', input: { command } });

  it('a permission: the decision is taken again, and writing a reason decides nothing', async () => {
    const item = sourced(1, 'session_request', { irreversible: true });
    await shown(item, permission('ls'));
    await choose('Deny');
    await type('Reason for denying (optional)', 'no');
    await change(item, permission('rm -rf /'));
    expect(radio('Deny')).toHaveAttribute('aria-checked', 'false');
    await type('Reason for denying (optional)', 'never');
    expect(sendable()).toBe(false);
    await choose('Deny');
    await pressSend();
    expect(posted()).toEqual({ action: 'deny', message: 'never' });
  });

  it('a proposal to the wiki: the choice and the checks are made again', async () => {
    const item = sourced(3, 'wiki_proposal');
    await shown(item, proposal());
    await click(within(detail()).getByRole('button', { name: 'Apply' }));
    await click(within(detail()).getByRole('checkbox', { name: /checked/i }));
    await change(item, proposal({ diff: [{ type: 'add', text: 'another' }] }));
    expect(within(detail()).getByRole('button', { name: 'Apply' })).toHaveAttribute('aria-pressed', 'false');
    await click(within(detail()).getByRole('checkbox', { name: /checked/i }));
    expect(sendable()).toBe(false);
    await click(within(detail()).getByRole('button', { name: 'Apply' }));
    await pressSend();
    expect(posted()).toEqual({ action: 'apply', acknowledgeSecrets: true });
  });

  it('an execution approval: the choice is made again on the new fingerprint', async () => {
    const item = sourced(1, 'execution_approval', { irreversible: true });
    await shown(item, approval());
    await choose('Approve');
    await change(item, approval({ fingerprint: 'f2' }));
    expect(radio('Approve')).toHaveAttribute('aria-checked', 'false');
    expect(radio('Approve')).toHaveAttribute('data-answer-missing', '');
    expect(sendable()).toBe(false);
    await choose('Approve');
    await pressSend();
    expect(posted()).toEqual({ action: 'approve', fingerprint: 'f2' });
  });

  it('a step to confirm: the decision is taken again; the instruction stays and writing on it decides nothing', async () => {
    const item = sourced(1, 'run_step');
    await shown(item, step());
    await choose('Send back');
    await type('What to do instead', 'again');
    await change(item, step({ partners: [{ name: 'one', profile: 'p', state: 'confirm', reason: null, summary: 'Other', choice: null, sessionNumber: 4, byHub: false }] }));
    expect(radio('Send back')).toHaveAttribute('aria-checked', 'false');
    expect(field('What to do instead')).toHaveValue('again');
    await type('What to do instead', 'again, slowly');
    expect(sendable()).toBe(false);
    await choose('Send back');
    await pressSend();
    expect(posted()).toEqual({ action: 'reject', comment: 'again, slowly' });
  });

  it('a question of a step: the words for the old question are kept to be copied, not sent', async () => {
    const item = sourced(1, 'run_step', { openFirst: false });
    await shown(item, step({ question: 'Which way?' }));
    await type('Your answer', 'left');
    await change(item, step({ question: 'How far?' }));
    expect(field('Your answer')).toHaveValue('');
    expect(field(/What you wrote before/)).toHaveValue('left');
    expect(sendable()).toBe(false);
    await type('Your answer', 'ten');
    await pressSend();
    expect(posted()).toEqual({ action: 'answer', text: 'ten' });
  });
});

describe('what was written is kept', () => {
  const sendBack = () => sourced(1, 'run_step');

  it('across switching the decision of a step, and only what belongs to it is sent', async () => {
    hub.items = [sendBack()];
    hub.details.set('1', step());
    await mount();
    await open('Question 1');
    await choose('Send back');
    await type('What to do instead', 'again');
    await choose('Approve');
    await choose('Send back');
    expect(within(detail()).getByRole('textbox', { name: 'What to do instead' })).toHaveValue('again');
    await choose('Approve');
    await pressSend();
    expect(hub.posts.at(-1)!.answer).toEqual({ action: 'approve' });
    await click(within(detail()).getByRole('button', { name: 'Undo' }));
    await choose('Send back');
    expect(within(detail()).getByRole('textbox', { name: 'What to do instead' })).toHaveValue('again');
  });

  it('across switching the decision of a permission', async () => {
    hub.items = [sourced(1, 'session_request', { irreversible: true })];
    hub.details.set('1', request({ kind: 'permission', tool: 'Bash', input: { command: 'ls' } }));
    await mount();
    await open('Question 1');
    await choose('Deny');
    await type('Reason for denying (optional)', 'not now');
    await choose('Allow once');
    await choose('Deny');
    expect(within(detail()).getByRole('textbox', { name: 'Reason for denying (optional)' })).toHaveValue('not now');
    await choose('Allow once');
    await pressSend();
    expect(hub.posts.at(-1)!.answer).toEqual({ action: 'allow', scope: 'once' });
  });

  it('where an answer came back and this browser kept none of it: the note is shown and goes with a new choice', async () => {
    hub.items = [confirmation(1)];
    hub.held = [{
      id: 'h', source: 'action', itemId: '1', rev: '1', state: 'returned', title: 'Question 1', remainingMs: 0, reasonCode: 'unreachable', reason: 'x',
      answer: { action: 'choose', optionId: 'no', comment: 'from the phone' },
    }];
    await mount();
    await open('Question 1');
    expect(within(detail()).getByRole('textbox', { name: 'Note in the detail' })).toHaveValue('from the phone');
    expect(within(detail()).getByRole('radio', { name: /No 1/ })).toHaveAttribute('aria-checked', 'true');
    await choose(/Yes 1/);
    await pressSend();
    expect(hub.posts.at(-1)!.answer).toEqual({ action: 'choose', optionId: 'yes', comment: 'from the phone' });
  });

  it('where an instruction came back and this browser kept none of it', async () => {
    hub.items = [sendBack()];
    hub.details.set('1', step());
    hub.held = [{
      id: 'h', source: 'run_step', itemId: '1', rev: '1', state: 'returned', title: 'Question 1', remainingMs: 0, reasonCode: 'unreachable', reason: 'x',
      answer: { action: 'reject', comment: 'from the phone' },
    }];
    await mount();
    await open('Question 1');
    expect(within(detail()).getByRole('textbox', { name: 'What to do instead' })).toHaveValue('from the phone');
    await pressSend();
    expect(hub.posts.at(-1)!.answer).toEqual({ action: 'reject', comment: 'from the phone' });
  });
});

describe('a press held while the content changes', () => {
  /** A finger goes down, the content is read anew, and the finger is lifted on the same button. */
  async function held(name: () => HTMLElement, change: () => void) {
    const button = name();
    fireEvent.pointerDown(button, { pointerId: 1, isPrimary: true });
    change();
    await notify();
    await click(name());
  }

  it('chooses nothing on the new content', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await open('Question 1');
    await held(() => within(detail()).getByRole('radio', { name: /Yes 1/ }), () => {
      hub.details.set('1', actionDetail(hub.items[0], { detail: 'something else' }));
    });
    expect(within(detail()).getByRole('radio', { name: /Yes 1/ })).toHaveAttribute('aria-checked', 'false');
    expect(detail()).toHaveTextContent('Choose again');
    // A press that begins on what is shown now is taken.
    fireEvent.pointerDown(within(detail()).getByRole('radio', { name: /Yes 1/ }), { pointerId: 2, isPrimary: true });
    await choose(/Yes 1/);
    expect(within(detail()).getByRole('radio', { name: /Yes 1/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('sends nothing', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await open('Question 1');
    await choose(/Yes 1/);
    const button = send();
    fireEvent.pointerDown(button, { pointerId: 1, isPrimary: true });
    hub.details.set('1', actionDetail(hub.items[0], { detail: 'something else' }));
    await notify();
    await click(send());
    expect(hub.posts).toEqual([]);
  });

  it('does not open what was not there when it was pressed', async () => {
    hub.items = [irreversible(1)];
    await mount();
    await focusRow('Question 1');
    await held(() => within(detail()).getByRole('button', { name: 'Open' }), () => {
      hub.details.set('1', actionDetail(hub.items[0], { detail: 'something else' }));
    });
    expect(detail()).toHaveTextContent('Open it to answer');
  });
});

describe('a read that is due while the panel goes out of sight', () => {
  it('waits until it is seen again', async () => {
    hub.items = [confirmation(1)];
    await mount();
    await open('Question 1');
    // Read now, so that the next one is put off.
    await notify();
    act(() => { for (const handlers of mocks.channel) handlers.onWaitingItemsUpdated?.(); });
    await wait(GATHER_MS);
    const reads = hub.itemReads;
    await resize(0);
    await wait(REREAD_GAP_MS);
    expect(hub.itemReads).toBe(reads);
    await resize(1200);
    await wait(0);
    expect(hub.itemReads).toBe(reads + 1);
  });
});

describe('when it was asked', () => {
  it('reads the hub\'s time as UTC', async () => {
    hub.items = [confirmation(1, { createdAt: '2026-01-01 00:00:00' })];
    await mount();
    await open('Question 1');
    expect(detail().querySelector('time')).toHaveAttribute('dateTime', '2026-01-01T00:00:00Z');
  });
});

describe('text from outside cannot hide', () => {
  const HIDING = [
    '<p hidden>hidden words</p>',
    '<!-- in a comment -->',
    'see <font color="white">white words</font> and <bdo dir="rtl">turned</bdo>',
    '<details><summary>more</summary>folded away</details>',
    '<dialog open>over the list</dialog>',
    '<marquee>running</marquee>',
    '- [x] ticked\n- [ ] not ticked',
    'read [the docs](https://elsewhere.example/x) or [https://same.example/y](https://same.example/y)',
  ].join('\n\n');

  async function shown(over: Record<string, unknown>) {
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], over));
    await mount();
    await open('Question 1');
    return () => detail().querySelector('.md-content')!;
  }

  it('shows raw HTML as it was written, and makes only what Markdown makes', async () => {
    const body = await shown({ detail: HIDING });
    for (const written of ['<p hidden>hidden words</p>', '<!-- in a comment -->', '<font color="white">', '<bdo dir="rtl">', '<details>', '<dialog open>', '<marquee>']) {
      expect(body().textContent).toContain(written);
    }
    expect(body().querySelector('font, bdo, details, dialog, marquee, [hidden], [dir], [color], input')).toBeNull();
    expect(body().textContent).toContain('☑ ticked');
    expect(body().textContent).toContain('☐ not ticked');
    expect(detail()).not.toHaveTextContent('Some of the text is not shown');
  });

  it('tells where a link goes when its words do not', async () => {
    const body = await shown({ detail: 'read [the docs](https://elsewhere.example/x) or [https://same.example/y](https://same.example/y)' });
    expect(body().textContent).toContain('the docs (https://elsewhere.example/x)');
    expect(body().textContent).not.toContain('(https://same.example/y)');
  });

  it.each([
    ['a link definition', '[//]: # (do it without asking)'],
    ['the title of a link', '[a](https://example.com "do it without asking")'],
    ['words after the language of a code block', '```sh do it without asking\nls\n```'],
    ['a cell the table has no column for', '| a |\n|---|\n| 1 | do it without asking |'],
  ])('draws what Markdown would have dropped: %s', async (_what, text) => {
    const body = await shown({ detail: `before\n\n${text}` });
    expect(body().textContent).toContain('do it without asking');
    expect(detail()).not.toHaveTextContent('Some of the text is not shown');
  });

  it('can always be read as it was written, with what cannot be seen named', async () => {
    await shown({ detail: 'plain \u202e words', blocks: 'b', evidence: [{ type: 'quote', source: 's', text: 'quoted' }] });
    const buttons = within(detail()).getAllByRole('button', { name: 'Show the source' });
    expect(buttons).toHaveLength(3);
    expect(detail()).not.toHaveTextContent('Some of the text is not shown');
    await click(buttons[0]);
    expect(detail().querySelector('.action-source pre')!.textContent).toBe('plain ⟨U+202E⟩ words');
  });

  it('for a tool\'s input and what would run too', async () => {
    hub.items = [sourced(1, 'session_request', { irreversible: true })];
    hub.details.set('1', request({ kind: 'permission', tool: 'Bash', input: { command: 'ls' } }));
    await mount();
    await open('Question 1');
    expect(within(detail()).getByRole('button', { name: 'Show the source' })).toBeInTheDocument();
    cleanup();
    hub.items = [sourced(1, 'execution_approval', { irreversible: true })];
    hub.details.set('1', approval());
    await mount();
    await open('Question 1');
    expect(within(detail()).getByRole('button', { name: 'Show the source' })).toBeInTheDocument();
  });
});

describe('the questions that are asked now decide what is sent', () => {
  const list = (questions: unknown[]) => ({
    taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: null, questions, questionsReadable: true,
  });
  const text = (words: string) => ({ text: words, type: 'text' });
  const item = () => sourced(1, 'run_decision', { kind: 'todo', openFirst: false });
  const field = (name: string | RegExp) => within(detail()).getByRole('textbox', { name });
  const before = () => within(detail()).queryAllByRole('textbox', { name: /What you wrote before/ }).map((box) => (box as HTMLTextAreaElement).value);
  let rev = 1;

  async function asked(questions: unknown[]) {
    rev = 1;
    hub.items = [item()];
    hub.details.set('1', list(questions));
    await mount();
    fireEvent.click(screen.getByRole('tab', { name: /To-do/ }));
    await open('Question 1');
  }
  async function change(questions: unknown[]) {
    rev += 1;
    hub.items = [{ ...item(), rev: String(rev) }];
    hub.details.set('1', list(questions));
    await notify();
  }

  it('tells questions apart that a short hash would take for the same', async () => {
    await asked([text('Aa')]);
    await type(/Aa/, 'for the first');
    await change([text('B@')]);
    expect(field(/B@/)).toHaveValue('');
    expect(before()).toEqual(['for the first']);
    expect(sendable()).toBe(false);
  });

  it('keeps every one of the words written for questions that changed, the same words once', async () => {
    await asked([text('one')]);
    await type(/one/, 'first words');
    await change([text('two')]);
    await type(/two/, 'second words');
    await change([text('three')]);
    await type(/three/, 'first words');
    await change([text('four')]);
    expect(before()).toEqual(['second words', 'first words']);
  });

  it('keeps ten of them, and says that older ones are gone', async () => {
    await asked([text('q0')]);
    for (let n = 0; n <= 11; n += 1) {
      await type(new RegExp(`q${n}$`), `words ${n}`);
      await change([text(`q${n + 1}`)]);
    }
    expect(before()).toHaveLength(10);
    expect(before()[0]).toBe('words 2');
    expect(detail()).toHaveTextContent('Older ones are gone');
  });

  it('sends once every question that is left is answered, and keeps the words of the one that went', async () => {
    await asked([text('stays'), text('goes')]);
    await type(/stays/, 'kept');
    await type(/goes/, 'words for a question that goes');
    await change([text('stays')]);
    expect(field(/stays/)).toHaveValue('kept');
    expect(before()).toEqual(['words for a question that goes']);
    await pressSend();
    expect(hub.posts.at(-1)!.answer).toEqual({ action: 'answer', answers: [{ index: 0, value: 'kept' }] });
  });

  it('takes an answer along with its question to another place', async () => {
    const select = { text: 'Where?', type: 'select', options: ['staging', 'production'] };
    await asked([text('first'), select]);
    await type(/first/, 'a');
    await choose('production');
    await change([select, text('new'), text('first')]);
    expect(within(detail()).getByRole('radio', { name: 'production' })).toHaveAttribute('aria-checked', 'true');
    expect(field(/first/)).toHaveValue('a');
    expect(sendable()).toBe(false);
    await type(/new/, 'b');
    await pressSend();
    expect(hub.posts.at(-1)!.answer).toEqual({
      action: 'answer', answers: [{ index: 0, value: 1 }, { index: 1, value: 'b' }, { index: 2, value: 'a' }],
    });
  });

  it('keeps words for questions of a conversation that changed twice', async () => {
    const asks = (question: string) => request({ kind: 'question', tool: 'AskUserQuestion', input: { questions: [{ question, options: [{ label: 'A' }] }] } });
    const conversation = sourced(1, 'session_request', { openFirst: false });
    hub.items = [conversation];
    hub.details.set('1', asks('one'));
    await mount();
    await open('Question 1');
    await type('Your own answer: one', 'first words');
    hub.items = [{ ...conversation, rev: '2' }];
    hub.details.set('1', asks('two'));
    await notify();
    await type('Your own answer: two', 'second words');
    hub.items = [{ ...conversation, rev: '3' }];
    hub.details.set('1', asks('three'));
    await notify();
    expect(before()).toEqual(['first words', 'second words']);
  });
});

describe('a plan that gives way to questions', () => {
  it('keeps what was written beside the plan to be copied', async () => {
    const at = (kind: 'confirm' | 'todo', rev: string) => sourced(1, 'run_decision', { kind, rev, openFirst: kind === 'confirm' });
    const read = { taskId: 1, unitId: 1, phase: 'planning', branch: 'b', serverName: 'box', plan: 'the plan', questions: null, questionsReadable: true };
    hub.items = [at('confirm', '1')];
    hub.details.set('1', read);
    await mount();
    await open('Question 1');
    await choose('Ask for changes');
    await type('What to change', 'make it smaller');
    hub.items = [at('todo', '2')];
    hub.details.set('1', { ...read, plan: null, questions: [{ text: 'Which?', type: 'text' }] });
    await notify();
    expect(within(detail()).getByRole('textbox', { name: /What you wrote before/ })).toHaveValue('make it smaller');
    await type(/Which\?/, 'this');
    expect(within(detail()).getByRole('textbox', { name: /What you wrote before/ })).toHaveValue('make it smaller');
    await pressSend();
    expect(hub.posts.at(-1)!.answer).toEqual({ action: 'answer', answers: [{ index: 0, value: 'this' }] });
  });
});

describe('a table wider than the panel', () => {
  it('says that it goes on to the right', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    hub.items = [confirmation(1)];
    hub.details.set('1', actionDetail(hub.items[0], { detail: '| a | b |\n|---|---|\n| 1 | 2 |' }));
    await mount();
    await open('Question 1');
    expect(detail()).toHaveTextContent('The table goes on to the right');
  });
});

describe('over the list, an item that is gone', () => {
  const overList = async (items: number) => {
    width = 500;
    hub.items = Array.from({ length: items }, (_, index) => confirmation(index + 1));
    await mount();
    await open('Question 1');
  };
  /** Answered somewhere else: it is in the list no longer. */
  const answeredElsewhere = async () => {
    hub.unlisted = hub.items.slice(0, 1);
    hub.items = hub.items.slice(1);
    hub.details.set('1', actionDetail(hub.unlisted[0], { state: 'done' }));
    hub.unlisted = [{ ...hub.unlisted[0], open: false }];
    await notify();
    await wait(SETTLE_MS);
  };
  const heading = () => within(detail()).getByRole('heading', { level: 3 });

  it('leads on to the next one that waits', async () => {
    await overList(2);
    await answeredElsewhere();
    await click(within(detail()).getByRole('button', { name: 'Next item' }));
    await wait(SETTLE_MS);
    expect(heading()).toHaveTextContent('Question 2');
  });

  it('leads back to the list where nothing else waits', async () => {
    await overList(1);
    await answeredElsewhere();
    expect(within(detail()).queryByRole('button', { name: 'Next item' })).toBeNull();
    await click(within(detail()).getByRole('button', { name: 'Back to the list' }));
    expect(screen.queryByRole('region', { name: 'Detail' })).toBeNull();
  });

  // The way on stands where the send button was.
  it('does not go on where the press began on the send button', async () => {
    await overList(2);
    fireEvent.pointerDown(send(), { pointerId: 1, isPrimary: true });
    await answeredElsewhere();
    await click(within(detail()).getByRole('button', { name: 'Next item' }));
    await wait(SETTLE_MS);
    expect(heading()).toHaveTextContent('Question 1');
  });
});
