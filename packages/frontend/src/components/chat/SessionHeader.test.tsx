import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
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
