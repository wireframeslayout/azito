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
import { REREAD_GAP_MS, SETTLE_MS } from './useItemDetail';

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
    <HotkeyProvider>
      <WaitingItemsProvider enabled>
        {Array.from({ length: tabs }, (_, index) => <div key={index} data-testid={`tab-${index}`}><ActionsTab /></div>)}
      </WaitingItemsProvider>
    </HotkeyProvider>,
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
  reasons: [], workflow: 'Flow', stepId: 'a', stepLabel: 'Review', attempt: 1, question: null, choices: null,
  partners: [{ name: 'one', profile: 'p', state: 'confirm', reason: null, summary: 'It is done', choice: null, sessionNumber: 4 }],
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
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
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
    expect(hub.itemReads).toBe(1);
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
    expect(detail()).toHaveTextContent('Answered elsewhere');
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
    await click(screen.getByRole('button', { name: 'Choose the rest as suggested' }));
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
    expect(body.querySelector('select, img, [data-press], [role]')).toBeNull();
    expect([...body.querySelectorAll('button')].map((button) => button.className)).toEqual(['md-remote']);
    expect(body.querySelector('.choice-button, .btn')).toBeNull();
    for (const link of body.querySelectorAll('a[href]')) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('href')).not.toMatch(/^javascript:/);
    }
    expect(body.textContent!.match(/⟨U\+202E⟩/g)).toHaveLength(2);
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
