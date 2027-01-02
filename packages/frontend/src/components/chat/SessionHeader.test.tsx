import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThreadHeaderSlotContext } from '../threads/threadHeaderSlot';
import i18n from '../../i18n';
import { headlessCapabilities } from '../transcript/chatCapabilities';
import SessionHeader from './SessionHeader';
import type { SessionDetail } from './sessionTypes';

const header = (threadTitle?: string) => render(
  <SessionHeader
    detail={{ session: { title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: '2026' }, conversations: [] } as unknown as SessionDetail}
    shown="h" onShow={() => {}} onSettings={() => {}} onArchive={() => {}} capabilities={headlessCapabilities('chat', true)} subagents={null} messagesButton={null} messagingItem={null} menuRef={{ current: null }}
    threadTitle={threadTitle}
  />,
);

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
      subagents={null} messagesButton={null} messagingItem={null} menuRef={{ current: null }}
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
    <ThreadHeaderSlotContext.Provider value={{ active: true, buttons, menu: { current: null }, setMenuItems }}>
      <SessionHeader
        detail={{ session: { title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: null, activity: 'idle' }, conversations: [{ harnessSessionId: 'old' }] } as unknown as SessionDetail}
        shown="h" onShow={() => {}} onSettings={onSettings} onArchive={() => {}} onOpenCli={() => {}} capabilities={headlessCapabilities('chat', true)}
        subagents={<button type="button">agents</button>} messagesButton={null} messagingItem={null} menuRef={{ current: null }} threadTitle="Plan"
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
      subagents={null} messagesButton={null} messagingItem={null} menuRef={{ current: null }} threadTitle="Plan" showsState
    />,
  );
  expect(screen.getByText(i18n.t('chat:activity.waiting'))).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: i18n.t('chat:menu') }));
  for (const item of screen.getAllByRole('menuitem')) expect(item.querySelector('.menu-item-icon')).not.toBeNull();
});
