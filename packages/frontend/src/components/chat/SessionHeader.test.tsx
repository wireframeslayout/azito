import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../../i18n';
import { headlessCapabilities } from '../transcript/chatCapabilities';
import SessionHeader from './SessionHeader';
import type { SessionDetail } from './sessionTypes';

const header = (threadTitle?: string) => render(
  <SessionHeader
    detail={{ session: { title: 'Plan', number: 34, harnessSessionId: 'h', archivedAt: '2026' }, conversations: [] } as unknown as SessionDetail}
    shown="h" onShow={() => {}} onSettings={() => {}} onArchive={() => {}} capabilities={headlessCapabilities('chat')} subagents={null} messagesButton={null} messagingItem={null} menuRef={{ current: null }}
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
