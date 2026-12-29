// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import i18n from '../../i18n';
import SubagentChat from './SubagentChat';
import type { Subagent } from './subagents';

const mobile = vi.hoisted(() => ({ value: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.value }));
const notified = vi.hoisted(() => ({ subagents: (_: { windowId: number; sessionId: string }) => {} }));
vi.mock('../../hooks/useNotificationChannel', () => ({
  useNotificationChannel: (handlers: { onSubagentsUpdated?: typeof notified.subagents }) => { if (handlers.onSubagentsUpdated) notified.subagents = handlers.onSubagentsUpdated; },
}));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));

const t = (key: string, values?: Record<string, unknown>) => i18n.t(`transcript:${key}`, values) as string;

const agent = (n: number, over: Partial<Subagent> = {}): Subagent => ({
  id: `a${n}`, name: `agent ${n}`, description: `task ${n}`, agentType: 'Explore', model: null, status: 'finished', toolUseId: null, startedAtMs: n, ...over,
});
const many = (count: number) => Array.from({ length: count }, (_, i) => agent(i + 1));

let list: Subagent[] | 'error';
let parentEntries: unknown[];
let later: unknown[];
let read: string[];
/** Set: the next answer to a URL it matches waits until it is released. */
let hold: { matches: (url: string) => boolean; release?: () => void } | null;

beforeEach(() => {
  vi.useFakeTimers();
  mobile.value = false;
  list = [];
  parentEntries = [];
  later = [];
  read = [];
  hold = null;
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    read.push(url);
    if (hold?.matches(url) && !hold.release) {
      const held = hold;
      await new Promise<void>((resolve) => { held.release = resolve; });
    }
    if (url.includes('input-candidates')) return new Response(JSON.stringify({ candidates: [], state: 'ready' }));
    if (url.includes('/subagents?')) {
      if (list === 'error') return new Response(JSON.stringify({ error: 'agent_unreachable' }), { status: 503 });
      return new Response(JSON.stringify({ sessionId: 's', subagents: list }));
    }
    // The parent has one more entry after its first page.
    const more = url.startsWith('/api/transcripts/claude/') && url.includes('offset=7');
    const entries = more ? later : url.includes('/subagents/') || url.includes('offset=') ? [] : parentEntries;
    return new Response(JSON.stringify({ entries, nextOffset: more ? 9 : url.includes('offset=9') ? 9 : 7, truncated: false, startOffset: 0, hasOlder: false }));
  }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollTo = () => {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function open() {
  const view = render(<SubagentChat windowId={5} serverName="srv" sessionId="s" agentType="claude" paneId="%1" agentDetected onParentChanged={() => {}} headerSlot={document.body} />, { wrapper: HotkeyProvider });
  await pass(50);
  return view;
}
const heading = () => document.querySelector<HTMLButtonElement>('.subagent-button')!;
const openList = () => { act(() => heading().focus()); fireEvent.click(heading()); return screen.getByRole('dialog', { name: t('subagents.title') }); };
const rows = () => Array.from(document.querySelectorAll('.subagent-row-name'), (row) => row.textContent);
const pick = (name: string) => { openList(); fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name} ?task`) })); };
const parent = () => document.querySelector<HTMLElement>('.chat-body-main')!;
const parentReads = () => read.filter((url) => url.startsWith('/api/transcripts/claude/')).length;
const log = () => parent().querySelector<HTMLElement>('.transcript-scroll')!;

it('does not read the subagents while the tab is hidden, and reads them once when it is shown', async () => {
  const chat = (isVisible: boolean) => <SubagentChat windowId={5} serverName="srv" sessionId="s" agentType="claude" paneId="%1" agentDetected isVisible={isVisible} onParentChanged={() => {}} headerSlot={document.body} />;
  const lists = () => read.filter((url) => url.includes('/subagents?')).length;
  const view = render(chat(true), { wrapper: HotkeyProvider });
  await pass(50);
  view.rerender(chat(false));
  const before = lists();
  await pass(30_000);
  expect(lists()).toBe(before);
  view.rerender(chat(true));
  await pass(50);
  expect(lists()).toBe(before + 1);
});

describe("a chat's subagents", () => {
  it('shows no button and no band where there are none', async () => {
    await open();
    expect(heading()).toBeNull();
    expect(screen.queryByRole('region', { name: t('subagents.title') })).toBeNull();
  });

  it.each([1, 8, 50])('holds %i of them in the button, leaving the conversation as it is', async (count) => {
    list = many(count);
    await open();
    expect(heading()).toHaveTextContent(t('subagents.button', { count }));
    // Without it the browser draws its own white button face.
    expect(heading()).toHaveClass('icon-btn');
    expect(parent().children).toHaveLength(2);
    openList();
    expect(rows()).toHaveLength(count);
    expect(screen.queryByRole('textbox', { name: t('subagents.filter') }) !== null).toBe(count >= 8);
  });

  it('lists those not seen to have ended first, newest first, and an unknown start last', async () => {
    list = [agent(1), agent(2, { status: 'unknown' }), agent(3), agent(4, { status: 'unknown', startedAtMs: null }), agent(5, { status: 'unknown' })];
    await open();
    openList();
    expect(rows()).toEqual(['agent 5', 'agent 2', 'agent 4', 'agent 3', 'agent 1']);
    expect(within(screen.getByRole('dialog')).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([t('subagents.groups.unknown'), t('subagents.groups.finished')]);
  });

  it('narrows the list by name, type or task', async () => {
    list = [...many(8), agent(9, { agentType: 'Plan' })];
    await open();
    openList();
    fireEvent.change(screen.getByRole('textbox', { name: t('subagents.filter') }), { target: { value: 'plan' } });
    expect(rows()).toEqual(['agent 9']);
    fireEvent.change(screen.getByRole('textbox', { name: t('subagents.filter') }), { target: { value: 'nothing' } });
    expect(screen.getByText(t('subagents.noMatch'))).toBeInTheDocument();
  });

  it('is opened, moved through and closed with the keyboard, giving the focus back', async () => {
    list = many(2);
    await open();
    const dialog = openList();
    expect(document.activeElement).toHaveTextContent('agent 2');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toHaveTextContent('agent 1');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await pass(1);
    expect(dialog).not.toBeInTheDocument();
    expect(document.activeElement).toBe(heading());
  });

  it('closes the list when it empties, and does not open it again by itself', async () => {
    list = many(2);
    await open();
    openList();
    list = [];
    await pass(5000);
    expect(screen.queryByRole('dialog')).toBeNull();
    list = many(2);
    await pass(5000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(heading()).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens as a sheet on a phone, with the count on the button', async () => {
    mobile.value = true;
    list = many(3);
    await open();
    expect(heading()).toHaveTextContent(/^3$/);
    expect(heading()).toHaveAccessibleName(t('subagents.button', { count: 3 }));
    expect(openList()).toHaveClass('bottom-sheet');
  });

  it('covers the parent without making it again, does not read it meanwhile, and comes back where it was', async () => {
    list = many(3);
    parentEntries = [{ uuid: 'u1', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: 'the parent' }] }];
    await open();
    const before = log();
    before.scrollTop = 40;

    pick('agent 2');
    await pass(50);
    expect(document.activeElement).toBe(heading());
    expect(parent()).toHaveAttribute('inert');
    expect(parent()).toHaveClass('is-covered');
    const cover = document.querySelector<HTMLElement>('.chat-body-cover')!;
    expect(within(cover).getByRole('heading', { name: 'agent 2' })).toBeInTheDocument();
    expect(within(cover).getByRole('combobox')).toBeDisabled();
    const readsWhenCovered = parentReads();
    await pass(10_000);
    expect(parentReads()).toBe(readsWhenCovered);

    fireEvent.click(within(cover).getByRole('button', { name: t('subagents.previous') }));
    expect(screen.getByRole('heading', { name: 'agent 3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t('subagents.previous') })).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(screen.getByRole('button', { name: t('subagents.parent') }));
    await pass(50);
    expect(parentReads()).toBe(readsWhenCovered + 1);
    expect(log()).toBe(before);
    expect(before.scrollTop).toBe(40);
    expect(parent()).not.toHaveAttribute('inert');
    expect(document.activeElement).toBe(heading());
  });

  it('goes back to the parent when the subagent being read is no longer listed', async () => {
    list = many(2);
    await open();
    pick('agent 1');
    list = [agent(2)];
    await pass(5000);
    expect(document.querySelector('.chat-body-cover')).toBeNull();
  });

  it('says in the list why it cannot be read, keeps the conversation, and reads it again when asked', async () => {
    list = 'error';
    parentEntries = [{ uuid: 'u1', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: 'the parent' }] }];
    await open();
    expect(screen.getByText('the parent')).toBeInTheDocument();
    expect(heading()).toHaveAccessibleName(t('subagents.buttonWithError', { label: t('subagents.title') }));
    openList();
    expect(screen.getByText(t('windowChat.notFound.agent_unreachable'))).toBeInTheDocument();
    list = many(1);
    fireEvent.click(screen.getByRole('button', { name: t('windowChat.retry') }));
    await pass(50);
    expect(rows()).toEqual(['agent 1']);
  });

  it('opens a subagent from the call that started it, and offers nothing for a call that started none listed', async () => {
    list = [agent(1, { toolUseId: 'toolu_1' })];
    const call = (id: string) => ({ kind: 'tool_use', name: 'Agent', input: '{}', truncated: false, toolUseId: id });
    parentEntries = [{ uuid: 'u1', type: 'assistant', timestamp: null, blocks: [call('toolu_1'), { kind: 'text', text: 'and' }, call('toolu_2')] }];
    await open();
    const buttons = screen.getAllByRole('button', { name: t('subagents.openFromCall'), hidden: true });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(screen.getByRole('heading', { name: 'agent 1' })).toBeInTheDocument();
  });

  it('takes an entry once when the parent is covered and shown again while its read is on the way', async () => {
    list = many(1);
    later = [{ uuid: 'u2', type: 'user', timestamp: null, blocks: [{ kind: 'text', text: 'said once' }] }];
    await open();
    hold = { matches: (url) => url.startsWith('/api/transcripts/claude/') && url.includes('offset=7') };
    await pass(2000);
    pick('agent 1');
    await pass(10);
    fireEvent.click(screen.getByRole('button', { name: t('subagents.parent') }));
    await pass(10);
    await act(async () => { hold!.release!(); });
    await pass(2000);
    expect(screen.getAllByText('said once')).toHaveLength(1);
  });

  it('keeps the focus on the row of a subagent that finishes', async () => {
    list = [agent(1), agent(2, { status: 'unknown' }), agent(3, { status: 'unknown' })];
    await open();
    openList();
    const row = screen.getByRole('button', { name: /^agent 2 ?task/ });
    act(() => row.focus());
    list = [agent(1), agent(2), agent(3, { status: 'unknown' })];
    await pass(5000);
    expect(rows()).toEqual(['agent 3', 'agent 2', 'agent 1']);
    expect(document.activeElement).toBe(row);
  });

  it('waits for a list slower than its clock, and reads once more for what was asked meanwhile', async () => {
    const lists = () => read.filter((url) => url.includes('/subagents?')).length;
    list = many(1);
    hold = { matches: (url) => url.includes('/subagents?') };
    await open();
    await pass(12_000);
    expect(lists()).toBe(1);
    act(() => { notified.subagents({ windowId: 5, sessionId: 's' }); notified.subagents({ windowId: 5, sessionId: 's' }); });
    expect(lists()).toBe(1);
    await act(async () => { hold!.release!(); });
    await pass(10);
    expect(heading()).toHaveTextContent(t('subagents.button', { count: 1 }));
    expect(lists()).toBe(2);
  });
});
