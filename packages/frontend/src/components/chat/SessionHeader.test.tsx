import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { usePressGuard } from '../../hooks/usePressGuard';
import { ThreadHeaderSlotContext, type ThreadHeaderSlot } from '../threads/threadHeaderSlot';
import i18n from '../../i18n';
import { headlessCapabilities } from '../transcript/chatCapabilities';
import SessionHeader from './SessionHeader';
import type { SessionDetail } from './sessionTypes';

const header = (threadTitle?: string) => render(
  <SessionHeader
    detail={{ session: { title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: '2026' }, conversations: [] } as unknown as SessionDetail}
    shown="h" onShow={() => {}} onSettings={() => {}} onArchive={() => {}} capabilities={headlessCapabilities('chat', true)} subagents={null} messages={null} messagingItem={null} menuRef={{ current: null }}
    threadTitle={threadTitle}
  />,
);

const NO_GUARD = { onPointerDownCapture: () => {}, onPointerCancelCapture: () => {}, onKeyDownCapture: () => {}, onClickCapture: () => {} };

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);

it('is the second heading on its own', () => {
  header();
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('PlanW-34');
});

it('ranks below a thread, and does not repeat its name', () => {
  header('Plan');
  expect(screen.getByRole('heading', { level: 3 }).textContent).toBe('W-34');
});

it('keeps a name of its own under a thread', () => {
  header('Another');
  expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('PlanW-34');
});

it.each([true, false])('offers the CLI only where the harness has one (%s), and archiving either way', (hasTerminal) => {
  render(
    <SessionHeader
      detail={{ session: { title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: null, activity: 'idle' }, conversations: [] } as unknown as SessionDetail}
      shown="h" onShow={() => {}} onSettings={() => {}} onArchive={() => {}} onOpenCli={() => {}} capabilities={headlessCapabilities('chat', hasTerminal)}
      subagents={null} messages={null} messagingItem={null} menuRef={{ current: null }}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Open in CLI' }) !== null).toBe(hasTerminal);
  fireEvent.click(screen.getByRole('button', { name: i18n.t('chat:menu') }));
  expect(screen.getByRole('menuitem', { name: i18n.t('chat:archive') })).toBeEnabled();
});

it('puts what it holds into the thread\'s header and menu, and keeps its heading for a screen reader', () => {
  const setMenuItems = vi.fn();
  const buttons = document.body.appendChild(document.createElement('span'));
  const onSettings = vi.fn();
  render(
    <ThreadHeaderSlotContext.Provider value={{ active: true, compact: false, buttons, press: NO_GUARD, menu: { current: null }, setMenuItems }}>
      <SessionHeader
        detail={{ session: { title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: null, activity: 'idle' }, conversations: [{ harnessSessionId: 'old' }] } as unknown as SessionDetail}
        shown="h" onShow={() => {}} onSettings={onSettings} onArchive={() => {}} onOpenCli={() => {}} capabilities={headlessCapabilities('chat', true)}
        subagents={{ render: () => <button type="button">agents</button>, open: false, close: () => {}, row: null }} messages={null} messagingItem={null} menuRef={{ current: null }} threadTitle="Plan"
      />
    </ThreadHeaderSlotContext.Provider>,
  );
  expect(document.querySelector('.chat-header')).toBeNull();
  expect(screen.getByRole('heading', { level: 3 })).toHaveClass('sr-only');
  expect(buttons).toHaveTextContent('agents');
  const items = setMenuItems.mock.lastCall![0] as { label: string; onClick: () => void }[];
  expect(items.map((item) => item.label)).toEqual([
    i18n.t('chat:conversationNumber', { number: 'W-34' }),
    ...['conversations.current', 'conversations.earlier', 'cli.open', 'settings', 'archiveThisConversation']
      .map((key) => i18n.t(`chat:${key}`, { number: 1 })),
  ]);
  items[4].onClick();
  expect(onSettings).toHaveBeenCalled();
  buttons.remove();
});

it('says how the conversation stands under a thread with no row of conversations, and gives its rows pictures', () => {
  render(
    <SessionHeader
      detail={{ session: { title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: null, activity: 'waiting', lastTurn: null, problem: null }, conversations: [] } as unknown as SessionDetail}
      shown="h" onShow={() => {}} onSettings={() => {}} onArchive={() => {}} capabilities={headlessCapabilities('chat', true)}
      subagents={null} messages={null} messagingItem={null} menuRef={{ current: null }} threadTitle="Plan" showsState
    />,
  );
  expect(screen.getByText(i18n.t('chat:activity.waiting'))).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('chat:menu') }));
  for (const item of screen.getAllByRole('menuitem')) expect(item.querySelector('.menu-item-icon')).not.toBeNull();
});

/** A heading whose place is at the end of a row of tabs, on a wide screen. */
function InRow({ more = {}, slot = {}, title = 'Plan', number = 34, onShow = () => {}, onOpenCli = () => {}, shown = 'h', conversations = [], buttons }: {
  more?: Record<string, unknown>; slot?: Partial<ThreadHeaderSlot>; title?: string | null; number?: number; shown?: string;
  onShow?: (id: string) => void; onOpenCli?: () => void; conversations?: { harnessSessionId: string }[]; buttons: HTMLElement;
}) {
  // One for as long as the heading is drawn, as a conversation has it.
  const [menuRef] = useState<{ current: HTMLDivElement | null }>(() => ({ current: null }));
  return (
    <ThreadHeaderSlotContext.Provider value={{ active: true, compact: false, buttons, press: NO_GUARD, menu: { current: null }, setMenuItems: null, ...slot }}>
      <SessionHeader
        detail={{ session: { id: number, title, number, harnessSessionId: 'h', archivedAt: null, activity: 'idle', lastTurn: null, problem: null, ...more }, conversations } as unknown as SessionDetail}
        shown={shown} onShow={onShow} onSettings={() => {}} onArchive={() => {}} onOpenCli={onOpenCli} capabilities={headlessCapabilities('chat', true)}
        subagents={null} messages={null} messagingItem={null} menuRef={menuRef} threadTitle="Thread"
      />
    </ThreadHeaderSlotContext.Provider>
  );
}
const place = () => document.body.appendChild(document.createElement('span'));
const openMenu = (name: string) => fireEvent.click(screen.getByRole('button', { name: `${i18n.t('chat:menu')}: ${name}` }));
const rows = () => [...screen.getByRole('menu').querySelectorAll('[data-menu-item]')].map((item) => item.textContent);

it('puts its own menu and "open in CLI" at the end of the row, each saying whose it is', () => {
  const buttons = place();
  render(<InRow buttons={buttons} />);
  const group = within(buttons).getByRole('group', { name: 'Plan W-34' });
  expect(within(group).getByRole('button', { name: `${i18n.t('chat:cli.open')}: Plan W-34` })).toHaveTextContent(i18n.t('chat:cli.open'));
  openMenu('Plan W-34');
  expect(rows()).not.toContain(i18n.t('chat:cli.open'));
  expect(rows()).toContain(i18n.t('chat:settings'));
  buttons.remove();
});

it('names a conversation with no title by its number', () => {
  const buttons = place();
  render(<InRow buttons={buttons} title={null} />);
  expect(screen.getByRole('group', { name: i18n.t('chat:untitled', { number: 34 }) })).toBeInTheDocument();
  buttons.remove();
});

it('moves "open in CLI" into the menu where there is little room', () => {
  const buttons = place();
  render(<InRow buttons={buttons} slot={{ compact: true }} />);
  expect(screen.queryByRole('button', { name: `${i18n.t('chat:cli.open')}: Plan W-34` })).toBeNull();
  openMenu('Plan W-34');
  expect(rows()).toContain(i18n.t('chat:cli.open'));
  buttons.remove();
});

it('keeps the number and the earlier records of an archived conversation in its menu', () => {
  const buttons = place();
  render(<InRow buttons={buttons} more={{ archivedAt: '2026' }} conversations={[{ harnessSessionId: 'old' }]} />);
  openMenu('Plan W-34');
  expect(rows()).toEqual([i18n.t('chat:conversationNumber', { number: 'W-34' }), i18n.t('chat:conversations.current'), i18n.t('chat:conversations.earlier', { number: 1 })]);
  buttons.remove();
});

it('says that an earlier record is read and goes back from it, the focus staying on the menu', () => {
  const buttons = place();
  const onShow = vi.fn();
  render(<InRow buttons={buttons} conversations={[{ harnessSessionId: 'old' }]} shown="old" onShow={onShow} />);
  const back = screen.getByRole('button', { name: `${i18n.t('chat:conversations.earlier', { number: 1 })}: ${i18n.t('chat:conversations.goToCurrent')}` });
  expect(back).toHaveTextContent(i18n.t('chat:conversations.earlier', { number: 1 }));
  fireEvent.click(back);
  expect(onShow).toHaveBeenCalledWith('h');
  expect(screen.getByRole('button', { name: `${i18n.t('chat:menu')}: Plan W-34` })).toHaveFocus();
  buttons.remove();
});

it('leaves the way back to the band where the current conversation waits', () => {
  const buttons = place();
  render(<InRow buttons={buttons} more={{ activity: 'waiting' }} conversations={[{ harnessSessionId: 'old' }]} shown="old" />);
  expect(screen.queryByRole('button', { name: new RegExp(i18n.t('chat:conversations.goToCurrent')) })).toBeNull();
  buttons.remove();
});

it('does not take a press on one conversation\'s button for another\'s that came into its place', async () => {
  const buttons = place();
  const opened = vi.fn();
  function Row({ shown }: { shown: number }) {
    const guard = usePressGuard(() => {});
    return (
      <>
        {[34, 35].map((number) => (
          <InRow key={number} buttons={buttons} number={number} slot={{ active: number === shown, press: guard.handlers }} onOpenCli={() => opened(number)} />
        ))}
      </>
    );
  }
  const cli = () => within(buttons).getByRole('button', { name: new RegExp(`^${i18n.t('chat:cli.open')}`) });
  const view = render(<Row shown={34} />);
  await act(async () => {});
  fireEvent.pointerDown(cli(), { pointerId: 1, isPrimary: true });
  view.rerender(<Row shown={35} />);
  fireEvent.pointerUp(cli(), { pointerId: 1 });
  fireEvent.click(cli());
  expect(opened).not.toHaveBeenCalled();
  // A press on what is there now is taken.
  fireEvent.pointerDown(cli(), { pointerId: 2, isPrimary: true });
  fireEvent.pointerUp(cli(), { pointerId: 2 });
  fireEvent.click(cli());
  expect(opened).toHaveBeenCalledWith(35);
  buttons.remove();
});

const panel = (label: string, count: number, open: () => void, more: { open?: boolean; close?: () => void } = {}) => ({
  render: (anchor?: object) => (anchor ? null : <button type="button">{label}</button>),
  open: false,
  close: () => {},
  ...more,
  row: { label, count, alert: false, open },
});

it('holds the buttons of the panels in the menu where there is little room, and says how much is in them', () => {
  const buttons = place();
  const opened = vi.fn();
  render(
    <ThreadHeaderSlotContext.Provider value={{ active: true, compact: true, buttons, press: NO_GUARD, menu: { current: null }, setMenuItems: null }}>
      <SessionHeader
        detail={{ session: { id: 1, title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: null, activity: 'waiting', lastTurn: null, problem: null }, conversations: [] } as unknown as SessionDetail}
        shown="h" onShow={() => {}} onSettings={() => {}} onArchive={() => {}} capabilities={headlessCapabilities('chat', true)}
        subagents={panel('Subagents 3', 3, () => opened('subagents'))} messages={panel('2 messages', 2, () => opened('messages'))}
        messagingItem={null} menuRef={{ current: null }} threadTitle="Thread" showsState
      />
    </ThreadHeaderSlotContext.Provider>,
  );
  const more = within(buttons).getByRole('button', { name: `${i18n.t('chat:menu')}: Plan W-34 · Subagents 3 · 2 messages · ${i18n.t('chat:activity.waiting')}` });
  expect(within(buttons).getAllByRole('button')).toEqual([more]);
  expect(more.querySelector('.thread-slot-count')).toHaveTextContent('5');
  expect(more.querySelector('.chat-mark')).not.toBeNull();
  fireEvent.click(more);
  fireEvent.click(screen.getByRole('menuitem', { name: '2 messages' }));
  expect(opened).toHaveBeenCalledWith('messages');
  buttons.remove();
});

it('says over the record that an earlier one is read where there is little room', () => {
  const buttons = place();
  const onShow = vi.fn();
  render(<InRow buttons={buttons} slot={{ compact: true }} conversations={[{ harnessSessionId: 'old' }]} shown="old" onShow={onShow} />);
  expect(within(buttons).queryByRole('button', { name: new RegExp(i18n.t('chat:conversations.goToCurrent')) })).toBeNull();
  expect(screen.getByText(i18n.t('chat:conversations.earlier', { number: 1 }), { selector: '.thread-earlier span' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('chat:conversations.goToCurrent') }));
  expect(onShow).toHaveBeenCalledWith('h');
  expect(screen.getByRole('button', { name: `${i18n.t('chat:menu')}: Plan W-34` })).toHaveFocus();
  buttons.remove();
});

it('takes the focus to the thread\'s menu when its own leaves the row', async () => {
  const buttons = place();
  const thread = document.body.appendChild(document.createElement('div'));
  thread.appendChild(document.createElement('button'));
  const menu = { current: thread };
  const view = render(<InRow buttons={buttons} slot={{ menu }} />);
  screen.getByRole('button', { name: `${i18n.t('chat:menu')}: Plan W-34` }).focus();
  view.rerender(<InRow buttons={buttons} slot={{ menu, setMenuItems: () => {} }} />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
  expect(thread.querySelector('button')).toHaveFocus();
  buttons.remove();
  thread.remove();
});

it('takes the focus to the thread\'s menu also when the row it stood in left the page first', async () => {
  const buttons = place();
  const thread = document.body.appendChild(document.createElement('div'));
  thread.appendChild(document.createElement('button'));
  const menu = { current: thread };
  const view = render(<InRow buttons={buttons} slot={{ menu }} />);
  screen.getByRole('button', { name: `${i18n.t('chat:menu')}: Plan W-34` }).focus();
  await act(async () => { buttons.remove(); });
  view.rerender(<InRow buttons={place()} slot={{ menu, setMenuItems: () => {} }} />);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
  expect(thread.querySelector('button')).toHaveFocus();
  thread.remove();
});

it.each([
  ['an open panel', true],
  ['the focus on its button', false],
])('takes the focus to "…" when the row gets too narrow with %s', async (_, isOpen) => {
  const buttons = place();
  const close = vi.fn();
  const [menuRef, subagents] = [{ current: null }, panel('Subagents 1', 1, () => {}, { open: isOpen, close })];
  const heading = (compact: boolean) => (
    <ThreadHeaderSlotContext.Provider value={{ active: true, compact, buttons, press: NO_GUARD, menu: { current: null }, setMenuItems: null }}>
      <SessionHeader
        detail={{ session: { id: 1, title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: null, activity: 'idle', lastTurn: null, problem: null }, conversations: [] } as unknown as SessionDetail}
        shown="h" onShow={() => {}} onSettings={() => {}} onArchive={() => {}} capabilities={headlessCapabilities('chat', true)}
        subagents={subagents} messages={null} messagingItem={null} menuRef={menuRef} threadTitle="Thread"
      />
    </ThreadHeaderSlotContext.Provider>
  );
  const view = render(heading(false));
  if (!isOpen) screen.getByRole('button', { name: 'Subagents 1' }).focus();
  view.rerender(heading(true));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
  expect(close).toHaveBeenCalledTimes(isOpen ? 1 : 0);
  expect(screen.getByRole('button', { name: new RegExp(`^${i18n.t('chat:menu')}`) })).toHaveFocus();
  buttons.remove();
});
